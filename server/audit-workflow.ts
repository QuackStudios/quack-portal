import {createHash,timingSafeEqual} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {controlledAuditId,controlledAuditWebsite,prospectAuditOrg,prospectAuditSite} from './audit-scope.js';
import type {Config} from './config.js';
import {audit,forbidden,HttpError,missing,scope,text,transaction,uuid,type Database,type Transaction} from './core.js';
import {auditCrmWriteAvailable,crmAccount,validateAuditCrmMapping} from './crm.js';
import {auditMailMode,auditMailProviderRecipient,deliverAuditMail} from './audit-mail.js';
import {CrmFailure} from './crm-provider.js';

const base='/api/audit-workflow/';
export const auditWorkflowPath=/^\/api\/audit-workflow\/(requests|controlled-request|controlled-landing-request|claim|crm|crm-preflight|delivered|acknowledge)$/;
const limit={config:{rateLimit:{max:30,timeWindow:'1 minute'}}};
const safeWebsite=z.url({protocol:/^https$/}).max(300).transform(value=>new URL(value))
  .refine(url=>!url.username&&!url.password&&!url.port&&!url.search&&!url.hash&&url.pathname==='/'&&
    /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(url.hostname)&&
    !/\.(localhost|local|internal|test|invalid|example|onion)$/.test(url.hostname))
  .transform(url=>url.origin+'/');
const intake=z.strictObject({id:uuid,firstName:text(60),lastName:text(60),businessName:text(120),
  email:z.email().max(254).transform(value=>value.toLowerCase()),
  phone:z.string().trim().regex(/^\+?[\d ().-]{7,35}$/).refine(value=>value.replace(/\D/g,'').length>=7),
  websiteUrl:safeWebsite,message:text(1500).optional(),
  consent:z.strictObject({auditContact:z.literal(true),privacyNoticeVersion:text(40),marketing:z.boolean().default(false)}),
  honeypot:z.literal('').optional()});
const delivered=z.strictObject({auditId:uuid,revision:z.number().int().positive(),deliveryId:text(120)});
function authorised(request:FastifyRequest,key?:string) {
  if(!key) throw missing();
  const header=request.headers.authorization;
  if(!header||!/^Bearer [a-fA-F0-9]{64}$/.test(header)||
    !timingSafeEqual(Buffer.from(header.slice(7),'hex'),Buffer.from(key,'hex'))) throw forbidden();
}
const recoverableMakeWake=`archived_at is null and dispatched_at is null
  and created_at>now()-interval '1 day' and make_wake_attempts<5
  and (make_wake_at is null or make_wake_at<now()-interval '5 minutes')`;

export function auditEvidenceGate(env:Config) {
  return {unrestricted:!env.auditProductionHost,
    owned:env.AUDIT_EVIDENCE_MODE==='owned'&&env.auditIntakeEnabled,
    reservedEmail:!env.auditIntakeEnabled?env.AUDIT_CONTROLLED_TEST_EMAIL??null:null};
}
export function auditEvidenceAllowed(env:Config,auditId:string,websiteUrl:string,email:string) {
  const gate=auditEvidenceGate(env);
  return gate.unrestricted||websiteUrl===controlledAuditWebsite&&
    (gate.owned||auditId===controlledAuditId&&gate.reservedEmail===email);
}
// The same policy is applied atomically before waking or claiming an audit.
export function auditEvidenceSql(env:Config,offset=0) {
  const gate=auditEvidenceGate(env);
  const params=[gate.unrestricted,controlledAuditWebsite,gate.owned,controlledAuditId,gate.reservedEmail];
  const [all,website,owned,reserved,email]=params.map((_,index)=>'$'+(offset+index+1));
  return {params,where:`(${all}::boolean or website_url=${website} and
    (${owned}::boolean or id=${reserved}::uuid and email=${email}))`};
}
export async function wakeAuditMake(pool:Database,env:Config,auditId:string,recovering=false) {
  if(!env.AUDIT_MAKE_WAKE_URL||!env.AUDIT_MAKE_WAKE_KEY) return false;
  const evidence=auditEvidenceSql(env,2);
  const {rows:[job]}=await auditScope(pool,db=>db.query<{make_wake_attempts:number}>(`update quack.website_audit_requests
    set make_wake_at=now(),make_wake_attempts=make_wake_attempts+1,make_wake_state='sending'
    where id=$1 and archived_at is null and dispatched_at is null
      and (make_wake_at is null or make_wake_at<now()-interval '30 seconds')
      and (not $2::boolean or (${recoverableMakeWake}))
      and ${evidence.where}
    returning make_wake_attempts`,[auditId,recovering,...evidence.params]));
  if(!job) return true;
  let accepted=false;
  try {
    const response=await fetch(env.AUDIT_MAKE_WAKE_URL,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(3000),
      headers:{'x-make-apikey':env.AUDIT_MAKE_WAKE_KEY,'Content-Type':'application/json'},
      body:JSON.stringify({version:1,event:'audit.requested',auditId})});
    accepted=response.ok;
  } catch { /* Scheduled recovery can wake Make again while the claim is pending. */ }
  await auditScope(pool,db=>db.query(`update quack.website_audit_requests set make_wake_state=$3
    where id=$1 and make_wake_attempts=$2`,[auditId,job.make_wake_attempts,accepted?'accepted':'failed']));
  return accepted;
}
export async function recoverAuditMakeWakes(pool:Database,env:Config) {
  if(!env.auditProductionHost||!auditEvidenceGate(env).owned||!env.AUDIT_MAKE_WAKE_URL||!env.AUDIT_MAKE_WAKE_KEY) {
    return {status:'disabled'};
  }
  const evidence=auditEvidenceSql(env);
  const {rows}=await auditScope(pool,db=>db.query<{id:string}>(`select id from quack.website_audit_requests
    where ${recoverableMakeWake} and ${evidence.where} order by created_at,id limit 5`,evidence.params));
  const results=await Promise.all(rows.map(({id})=>wakeAuditMake(pool,env,id,true)));
  return {status:results.includes(false)?'wake_failed':results.length?'wake_accepted':'idle'};
}
function auditScope<T>(pool:Database,run:(db:Transaction)=>Promise<T>) {
  return transaction(pool,async db=>{
    await scope(db,'org_id',prospectAuditOrg);
    return run(db);
  });
}
export function auditWorkflowRoutes(app:FastifyInstance,pool:Database,env:Config,
  log:(request:FastifyRequest,level:'info'|'error',fields:Record<string,unknown>,message:string)=>void,
  background?:(work:Promise<void>)=>void) {
  const scoped=<T>(run:(db:Transaction)=>Promise<T>)=>auditScope(pool,run);
  const submit=(controlled:boolean,viaLanding=false)=>async(request:FastifyRequest,reply:FastifyReply)=>{
    authorised(request,controlled&&!viaLanding?env.AUDIT_MAKE_KEY:env.AUDIT_REQUEST_KEY);
    if(controlled?(!env.auditProductionHost||env.auditIntakeEnabled||!env.AUDIT_CONTROLLED_TEST_EMAIL):!env.auditIntakeEnabled) {
      throw new HttpError(503,'audit_intake_closed','Audit intake is currently closed.');
    }
    const {honeypot:_ignored,...body}=intake.parse(request.body);
    if(controlled&&(body.id!==controlledAuditId||body.websiteUrl!==controlledAuditWebsite||body.email!==env.AUDIT_CONTROLLED_TEST_EMAIL||body.consent.marketing)) {
      throw forbidden();
    }
    const mailMode=auditMailMode(env,body.id);
    const hash=createHash('sha256').update(JSON.stringify(body)).digest('hex');
    const inserted=await scoped(async db=>{
      await db.query('select pg_advisory_xact_lock(681412073,hashtext($1))',[body.email]);
      const existing=await db.query('select body_hash from quack.website_audit_requests where id=$1',[body.id]);
      if(existing.rowCount) {
        if(existing.rows[0].body_hash!==hash) throw new HttpError(409,'audit_request_conflict','This request ID already belongs to a different submission.');
        return false;
      }
      const host=body.websiteUrl.replace(/^https:\/\/www\./,'https://');
      const recent=await db.query(`select website_url,created_at>now()-interval '1 hour' as recent from quack.website_audit_requests
        where email=$1 and created_at>now()-interval '1 day' limit 100`,[body.email]);
      if(recent.rows.some(row=>row.website_url.replace(/^https:\/\/www\./,'https://')===host)) {
        throw new HttpError(409,'audit_duplicate_request','An audit for this email and website was recently requested.');
      }
      if(recent.rows.filter(row=>row.recent).length>=3) throw new HttpError(429,'audit_request_limit','Too many audit requests for this email. Try later.');
      const result=await db.query(`insert into quack.website_audit_requests(id,name,email,phone,website_url,body_hash,crm_org_id,
        first_name,last_name,business_name,message,consent) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
        on conflict(id) do nothing returning id`,
        [body.id,body.firstName+' '+body.lastName,body.email,body.phone,body.websiteUrl,hash,env.AUDIT_CRM_ORG_ID??null,
          body.firstName,body.lastName,body.businessName,body.message??null,body.consent]);
      if(!result.rowCount) {
        const {rows:[old]}=await db.query('select body_hash from quack.website_audit_requests where id=$1',[body.id]);
        if(old.body_hash!==hash) throw new HttpError(409,'audit_request_conflict','This request ID already belongs to a different submission.');
      } else {
        if(mailMode!=='disabled') await db.query(`insert into quack.website_audit_mail(org_id,audit_id,kind,revision,mode,state)
          values($1,$2,'acknowledgement',0,$3,'queued')`,[prospectAuditOrg,body.id,mailMode]);
        await audit(db,prospectAuditOrg,null,'website_audit.requested',body.id);
      }
      return result.rowCount===1;
    });
    if(inserted) {
      const fields={auditId:body.id,mode:mailMode};
      const dispatch=auditEvidenceAllowed(env,body.id,body.websiteUrl,body.email);
      const downstream=Promise.allSettled([deliverAuditMail(pool,env,body.id,'acknowledgement'),
        dispatch?wakeAuditMake(pool,env,body.id):Promise.resolve(true)]).then(([mail,wake])=>{
        if(mail.status==='fulfilled') log(request,'info',{...fields,...mail.value},'Audit acknowledgement processed');
        else log(request,'error',fields,'Audit acknowledgement processing failed');
        if(env.AUDIT_MAKE_WAKE_URL&&(wake.status==='rejected'||!wake.value)) log(request,'error',{auditId:body.id},'Audit Make wake failed');
      });
      if(background) background(downstream);
      else await downstream;
    }
    return reply.code(inserted?201:200).send({auditId:body.id,status:'queued'});
  };
  app.post(base+'requests',limit,submit(false));
  app.post(base+'controlled-request',limit,submit(true));
  app.post(base+'controlled-landing-request',limit,submit(true,true));
  app.post(base+'acknowledge',limit,request=>{
    authorised(request,env.AUDIT_MAKE_KEY);
    const {auditId}=z.strictObject({auditId:uuid}).parse(request.body);
    return deliverAuditMail(pool,env,auditId,'acknowledgement');
  });
  app.post(base+'claim',limit,async request=>{
    authorised(request,env.AUDIT_MAKE_KEY);
    if(!env.AUDIT_INGEST_KEY) throw new HttpError(503,'audit_ingest_disabled','Configure the Make result intake first.');
    const {auditId}=z.strictObject({auditId:uuid.optional()}).parse(request.body??{});
    const evidence=auditEvidenceSql(env,1);
    return scoped(async db=>{
      await scope(db,'audit_ingest_org',prospectAuditOrg);
      const {rows:[row]}=await db.query(`with candidate as (
        select r.id from quack.website_audit_requests r
        where r.archived_at is null and ($1::uuid is null or r.id=$1)
        and ${evidence.where}
        and (r.dispatched_at is null or r.dispatched_at<now()-interval '30 minutes') and r.dispatched_count<5
        and not exists (select 1 from quack.website_audit_drafts d where (d.org_id,d.id)=(r.org_id,r.id) and d.status in ('draft','approved'))
        order by created_at,id limit 1 for update skip locked
      )
      update quack.website_audit_requests r set dispatched_at=clock_timestamp(),dispatched_count=r.dispatched_count+1
      from candidate where r.id=candidate.id returning r.id,r.name,r.business_name,r.message,r.website_url,r.dispatched_count,
        (extract(epoch from r.dispatched_at)*1000000)::bigint::text as claim_id`,[auditId??null,...evidence.params]);
      return {request:row?{auditId:row.id,clientName:row.name,businessName:row.business_name,primaryGoal:row.message,
        websiteUrl:row.website_url,attempt:row.dispatched_count,claimId:row.claim_id,
        resultPath:'/api/orgs/'+prospectAuditOrg+'/audit-ingest/'+prospectAuditSite+'/'+row.id}:null};
    });
  });
  app.post(base+'delivered',limit,async request=>{
    authorised(request,env.AUDIT_MAKE_KEY);
    const {auditId,revision,deliveryId}=delivered.parse(request.body);
    return scoped(async db=>{
      const {rows:[row]}=await db.query(`select delivery_id,sent_revision from quack.website_audit_requests where id=$1`,[auditId]);
      if(!row) throw missing();
      if(row.delivery_id!==deliveryId||row.sent_revision!==revision) {
        throw new HttpError(409,'audit_delivery_unverified','No matching provider-accepted delivery has been recorded.');
      }
      return {status:'recorded'};
    });
  });
  app.post(base+'crm',limit,async request=>{
    authorised(request,env.AUDIT_MAKE_KEY);
    return runAuditCrm(pool,env);
  });
  app.post(base+'crm-preflight',limit,async (request,reply)=>{
    authorised(request,env.AUDIT_MAKE_KEY);
    const pins=env.crmAuditTest;
    const productionPipeline=env.auditProductionHost?env.CRM_AUDIT_WRITE_PIPELINE:undefined;
    const org=env.AUDIT_CRM_ORG_ID;
    if(!org||!env.CRM_AUDIT_HIGHLEVEL_TOKEN||!(pins||productionPipeline&&env.CRM_AUDIT_WRITE_LOCATION)) {
      throw new HttpError(409,'crm_test_not_configured','Configure the audit CRM scope and dedicated credential first.');
    }
    try { return await scoped(async db=>{
      if(!pins) {
        await scope(db,'org_id',org);
        const {connection,credential,provider}=await crmAccount(db,env,org,'audit-preflight');
        await verifyCrmAuditMapping(connection,provider,credential,undefined,productionPipeline);
        return {status:'ready',intakeEnabled:env.auditIntakeEnabled,writeEnabled:env.CRM_AUDIT_WRITE_MODE==='live',emailMode:env.AUDIT_EMAIL_MODE,
          auditSenderConfigured:Boolean(env.AUDIT_RESEND_API_KEY&&env.AUDIT_EMAIL_FROM),
          generationConfigured:Boolean(env.AUDIT_INGEST_KEY&&env.AUDIT_MAKE_WAKE_KEY&&env.AUDIT_MAKE_WAKE_URL),
          automation:await provider.inspectAutomation(credential)};
      }
      const {rows:[target]}=await db.query(`select id,business_name,website_url,crm_contact_id,crm_opportunity_id from quack.website_audit_requests
        where id=$1 and crm_org_id=$2 and email=$3 and phone=$4 and archived_at is null`,
        [pins.auditRequestId,org,pins.email,pins.phone]);
      if(!target) throw new HttpError(409,'crm_test_request_mismatch','The saved audit does not match the configured test target.');
      await scope(db,'org_id',org);
      const {connection,credential,provider}=await crmAccount(db,env,org,'audit-preflight');
      await verifyCrmAuditMapping(connection,provider,credential,pins);
      const automation=await provider.inspectAutomation(credential);
      const records=target.crm_contact_id&&target.crm_opportunity_id?await provider.inspectAuditRecords(credential,{
        ...pins,contactId:target.crm_contact_id,opportunityId:target.crm_opportunity_id,
        businessName:target.business_name??undefined,website:target.website_url}):null;
      return {status:'ready',auditId:target.id,writeEnabled:env.CRM_AUDIT_WRITE_MODE==='staging-test',
        reportRecipientAllowed:env.AUDIT_EMAIL_MODE==='staging-test'&&Boolean(auditMailProviderRecipient(env,pins.email)),automation,records,
        candidate:await provider.inspectAuditCandidate(credential,pins)};
    }); } catch(error) {
      if(error instanceof CrmFailure&&error.upstream) {
        return reply.code(error.statusCode).send({error:{code:error.code},upstream:error.upstream});
      }
      throw error;
    }
  });
}

async function verifyCrmAuditMapping(connection:Awaited<ReturnType<typeof crmAccount>>['connection'],
  provider:Awaited<ReturnType<typeof crmAccount>>['provider'],credential:Awaited<ReturnType<typeof crmAccount>>['credential'],
  pins:Config['crmAuditTest'],livePipeline?:string) {
  const target=connection.audit_mapping;
  if(!target) throw new HttpError(409,'crm_mapping_required','Configure the audit mapping first.');
  validateAuditCrmMapping(connection.pipelines,target);
  if(pins) {
    if(target.pipelineId!==pins.pipelineId||target.requestedStageId!==pins.requestedStageId||
      target.sentStageId!==pins.sentStageId||target.preparationStageId!==pins.preparationStageId) {
      throw new HttpError(409,'crm_test_mapping_mismatch','The CRM mapping does not match the approved test pipeline and stages.');
    }
  }
  if(livePipeline&&target.pipelineId!==livePipeline) {
    throw new HttpError(409,'crm_mapping_changed','The CRM mapping does not match the configured production audit pipeline.');
  }
  if(pins||livePipeline) {
    const {pipelines}=await provider.inspectAudit(credential);
    validateAuditCrmMapping(pipelines,target);
  }
  return target;
}

export async function runAuditCrm(pool:Database,env:Config) {
  if(!auditCrmWriteAvailable(env)) return {status:'disabled'};
  const pins=env.CRM_AUDIT_WRITE_MODE==='staging-test'?env.crmAuditTest:undefined;
  const livePipeline=env.CRM_AUDIT_WRITE_MODE==='live'?env.CRM_AUDIT_WRITE_PIPELINE:undefined;
  return auditScope(pool,async db=>{
      const {rows:[job]}=await db.query(`select * from quack.website_audit_requests r where crm_org_id=$1
        and (archived_at is null or sent_at is not null)
        and (crm_opportunity_id is null or sent_at is not null and crm_sent_at is null)
        and (crm_last_attempt_at is null or crm_last_attempt_at<now()-interval '2 minutes')
        and ($2::uuid is null or (id=$2 and email=$3 and phone=$4 and archived_at is null))
        and ($5::text is null or crm_opportunity_id is null or exists(select 1 from quack.website_audit_mail m
          where m.audit_id=r.id and m.kind='report' and m.mode=$5 and m.state='accepted'
            and m.revision=r.sent_revision and m.provider_id=r.delivery_id))
        order by crm_last_attempt_at nulls first,created_at,id limit 1 for update skip locked`,
        [env.AUDIT_CRM_ORG_ID,pins?.auditRequestId??null,pins?.email??null,pins?.phone??null,pins?'staging-test':livePipeline?'live':null]);
      if(!job) return {status:'idle'};
      // Prevent concurrent requests for the same recipient from creating parallel matches.
      if(!(await db.query('select pg_try_advisory_xact_lock(681412072,hashtext($1)) as acquired',
        [job.crm_org_id+':'+job.email])).rows[0].acquired) return {status:'busy'};
      await db.query('update quack.website_audit_requests set crm_last_attempt_at=now() where id=$1',[job.id]);
      let linked:{contactId:string;opportunityId:string}|undefined;
      let accountId:string|undefined,providerName:string|undefined,pipelineId:string|undefined,requestedStage:string|undefined;
      let moved=false,failure:string|null=null;
      let upstream:CrmFailure['upstream'];
      try {
        await scope(db,'org_id',job.crm_org_id);
        if(!(await db.query('select id from quack.organisations where id=$1 for update',[job.crm_org_id])).rowCount) throw missing();
        const {credential,provider,connection}=await crmAccount(db,env,job.crm_org_id,'audit-write');
        const target=await verifyCrmAuditMapping(connection,provider,credential,pins,livePipeline);
        if(!provider.auditLead||!provider.move) throw new HttpError(409,'crm_mapping_required','Configure the audit mapping first.');
        accountId=connection.account_id;
        providerName=connection.provider;
        pipelineId=target.pipelineId;
        if(job.crm_opportunity_id) {
          if(job.crm_account_id!==accountId||job.crm_provider!==providerName||job.crm_pipeline_id!==pipelineId||
            job.crm_requested_stage_id!==target.requestedStageId) {
            throw new HttpError(409,'crm_mapping_changed','The CRM account or pipeline has changed.');
          }
          const fromStageIds=[target.requestedStageId,...(target.preparationStageId?[target.preparationStageId]:[])];
          await provider.move(credential,{opportunityId:job.crm_opportunity_id,contactId:job.crm_contact_id,
            pipelineId,fromStageIds,stageId:target.sentStageId,testContact:pins});
          moved=true;
        } else {
          requestedStage=target.requestedStageId;
          linked=await provider.auditLead(credential,{name:job.name,email:job.email,businessName:job.business_name??undefined,
            phone:job.phone??undefined,website:job.website_url,pipelineId,stageId:target.requestedStageId,testContact:pins});
        }
      } catch(error) {
        if(!(error instanceof HttpError)) throw error;
        failure=error.code;
        if(error instanceof CrmFailure) upstream=error.upstream;
      }
      await scope(db,'org_id',prospectAuditOrg);
      await db.query(`update quack.website_audit_requests set crm_error_code=$2,
        crm_contact_id=coalesce($3,crm_contact_id),crm_opportunity_id=coalesce($4,crm_opportunity_id),
        crm_account_id=coalesce(crm_account_id,$5),crm_provider=coalesce(crm_provider,$6),crm_pipeline_id=coalesce(crm_pipeline_id,$7),
        crm_requested_stage_id=coalesce(crm_requested_stage_id,$8),
        crm_sent_at=case when $9 then now() else crm_sent_at end where id=$1`,
        [job.id,failure,linked?.contactId??null,linked?.opportunityId??null,linked?accountId:null,linked?providerName:null,
          linked?pipelineId:null,linked?requestedStage:null,moved]);
      await audit(db,prospectAuditOrg,null,failure?'website_audit.crm_failed':moved?'website_audit.crm_sent':'website_audit.crm_linked',
        job.id,failure?{code:failure,upstream}:{});
      return {auditId:job.id,status:failure?'error':moved?'updated':'linked',errorCode:failure,upstream};
  });
}
