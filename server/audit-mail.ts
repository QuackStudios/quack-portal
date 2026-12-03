import {createHash,createHmac,randomUUID} from 'node:crypto';
import type {Config} from './config.js';
import {agencyRole,audit,HttpError,missing,scope,transaction,type Database,type Transaction} from './core.js';
import {controlledAuditId,prospectAuditOrg} from './audit-scope.js';
import {auditEmailPreview,legacyAuditEmail,type AuditEmailKind} from './audit-email-template.js';
export {auditEmailPreview} from './audit-email-template.js';

type Recipient={email:string;name:string;first_name:string|null;business_name:string|null};
const resendErrorNames=new Set(['validation_error','missing_api_key','restricted_api_key','invalid_permission',
  'suspended_api_key','invalid_idempotency_key','invalid_idempotent_request','concurrent_idempotent_requests',
  'rate_limit_exceeded','daily_quota_exceeded','monthly_quota_exceeded','internal_server_error']);
const retryWindowMs=23*60*60*1000;
const manualRecoveryCodes=['audit_mail_payload_changed','audit_mail_other_mode','audit_mail_retry_exhausted',
  'audit_mail_share_unavailable','audit_revision_unapproved'];

function quotaReset(code:string|undefined,now=new Date()) {
  const year=now.getUTCFullYear(),month=now.getUTCMonth();
  if(code==='monthly_quota_exceeded') return new Date(Date.UTC(year,month+1,1,0,1));
  if(code==='daily_quota_exceeded') return new Date(Date.UTC(year,month,now.getUTCDate()+1,0,1));
}

export function auditMailMode(env:Config,id:string) {
  return env.AUDIT_CONTROLLED_TEST_EMAIL&&id===controlledAuditId?'live':env.AUDIT_EMAIL_MODE;
}

export function auditMailProviderRecipient(env:Config,email:string,id?:string) {
  if(env.AUDIT_CONTROLLED_TEST_EMAIL&&id===controlledAuditId) {
    return email===env.AUDIT_CONTROLLED_TEST_EMAIL?email:undefined;
  }
  if(env.AUDIT_EMAIL_MODE==='live') return email;
  const address=email.trim().toLowerCase();
  if(env.AUDIT_EMAIL_MODE==='staging-test'&&env.auditEmailTestAllowlist.has(address)) return address;
}

export async function auditMailHistory(db:Transaction,id:string) {
  return (await db.query(`select kind,revision,mode,state,attempts,last_attempt_at as "lastAttemptAt",
    completed_at as "completedAt",provider_id as "providerId",error_code as "errorCode",retry_at as "retryAt"
    from quack.website_audit_mail where audit_id=$1
    order by created_at desc limit 10`,[id])).rows;
}
export async function recoverAuditMail(pool:Database,env:Config) {
  const restrictedId=env.AUDIT_CONTROLLED_TEST_EMAIL?controlledAuditId:null;
  const mode=restrictedId?auditMailMode(env,restrictedId):env.AUDIT_EMAIL_MODE;
  if(mode==='disabled') return {state:'disabled'};
  const {rows:[job]}=await transaction(pool,async db=>{
    await scope(db,'org_id',prospectAuditOrg);
    return db.query<{audit_id:string;kind:AuditEmailKind;revision:number;authorised_by:string|null}>(
      `select m.audit_id,m.kind,m.revision,m.authorised_by from quack.website_audit_mail m
      join quack.website_audit_requests r on (r.org_id,r.id)=(m.org_id,m.audit_id)
      where m.mode=$1 and m.state in ('queued','failed','sending')
        and ($4::uuid is null or (m.audit_id=$4 and r.email=$5))
        and (m.kind='acknowledgement' or (m.retry_at is not null and m.authorised_by is not null and r.sent_at is null))
        and r.archived_at is null and m.window_attempts<5 and (m.retry_at is null or m.retry_at<=now())
        and (m.error_code is null or m.error_code<>all($3::text[]))
        and ($1<>'staging-test' or m.attempts=0 or lower(trim(r.email))=any($2::text[]))
        and (m.last_attempt_at is null or m.last_attempt_at<now()-interval '2 minutes')
        and (m.window_started_at is null or m.window_started_at>now()-interval '23 hours')
      order by m.last_attempt_at nulls first,m.created_at,m.audit_id limit 1`,[mode,[...env.auditEmailTestAllowlist],manualRecoveryCodes,restrictedId,env.AUDIT_CONTROLLED_TEST_EMAIL??null]);
  });
  if(!job) return {state:'idle'};
  try {
    return await deliverAuditMail(pool,env,job.audit_id,job.kind,job.revision,job.authorised_by??undefined,true);
  } catch(error) {
    if(!(error instanceof HttpError)||!manualRecoveryCodes.includes(error.code)) throw error;
    await transaction(pool,async db=>{
      await scope(db,'org_id',prospectAuditOrg);
      await db.query(`update quack.website_audit_mail set state='failed',error_code=$5,retry_at=null
        where (audit_id,kind,revision,mode)=($1,$2,$3,$4)
          and (state in ('queued','failed') or state='sending' and last_attempt_at<now()-interval '2 minutes')`,
        [job.audit_id,job.kind,job.revision,mode,error.code]);
    });
    return {state:'failed',errorCode:error.code};
  }
}

export async function deliverAuditMail(pool:Database,env:Config,id:string,kind:AuditEmailKind,revision=0,userId?:string,recovering=false) {
  const mode=auditMailMode(env,id);
  if(mode==='disabled') {
    if(kind==='acknowledgement') return {state:'disabled'};
    throw new HttpError(503,'audit_mail_disabled','Audit email is disabled on this host.');
  }
  const scoped=<T>(run:(db:Transaction)=>Promise<T>)=>transaction(pool,async db=>{
    if(userId) await scope(db,'user_id',userId);
    await scope(db,'org_id',prospectAuditOrg);
    return run(db);
  });
  const tokenFor=(share:string)=>createHmac('sha256',Buffer.from(env.INGESTION_MASTER_KEY,'hex'))
    .update('quack-audit-mail-share:'+id+':'+revision+':'+share).digest('hex');
  const args=[id,kind,revision,mode];
  const job=await scoped(async db=>{
    const {rows:[request]}=await db.query<Recipient&{sent_at:Date|null,sent_revision:number|null}>(`select name,email,first_name,business_name,sent_at,sent_revision
      from quack.website_audit_requests where id=$1 and archived_at is null for update`,[id]);
    if(!request) throw missing();
    if(env.AUDIT_CONTROLLED_TEST_EMAIL&&id===controlledAuditId&&request.email!==env.AUDIT_CONTROLLED_TEST_EMAIL) {
      throw new HttpError(409,'recipient_not_allowlisted','The saved request does not match the controlled audit recipient.');
    }
    if(kind==='report') {
      if(!userId) throw missing();
      const approved=await db.query('select 1 from quack.website_audit_snapshots where org_id=$1 and id=$2 and revision=$3',
        [prospectAuditOrg,id,revision]);
      if(!approved.rowCount) throw new HttpError(409,'audit_revision_unapproved','Approve the exact saved revision before sending.');
      if(request.sent_at && request.sent_revision===revision) return {state:'accepted'};
      if (!recovering) {
        const current=await db.query('select max(revision) as revision from quack.website_audit_snapshots where org_id=$1 and id=$2',[prospectAuditOrg,id]);
        if(current.rows[0].revision!==revision) throw new HttpError(409,'audit_revision_superseded','Open the latest approved revision before verifying delivery.');
      }
    }
    const {rows:[old]}=await db.query(`select * from quack.website_audit_mail where (audit_id,kind,revision,mode)=($1,$2,$3,$4)`,args);
    if(mode==='staging-test'&&kind==='acknowledgement'&&!old) return {state:'disabled'};
    if(old?.state==='accepted'||old?.state==='simulated') return {state:old.state as string};
    if(recovering&&kind==='report') {
      if(!old?.retry_at||!userId||old.authorised_by!==userId||old.state==='sending'&&Date.now()-Number(old.last_attempt_at)<120_000) {
        return {state:'idle'};
      }
      if(!await agencyRole(db,userId)) {
        await db.query(`update quack.website_audit_mail set state='failed',retry_at=null,error_code='report_authorisation_unavailable'
        where (audit_id,kind,revision,mode)=($1,$2,$3,$4)`,args);
        return {state:'failed',errorCode:'report_authorisation_unavailable'};
      }
    }
    const recipient=auditMailProviderRecipient(env,request.email,id);
    if(recipient) {
      const {rows:[previous]}=await db.query<{state:string}>(`select state from quack.website_audit_mail
        where (audit_id,kind,revision)=($1,$2,$3) and mode<>$4 and mode in ('staging-test','live')
          and state in ('queued','sending','failed','accepted')`,args);
      if(previous?.state==='accepted') return {state:'accepted'};
      if(previous) throw new HttpError(409,'audit_mail_other_mode','Review the existing delivery attempt in its original mail mode.');
    }
    if(old?.retry_at&&Number(old.retry_at)>Date.now()) return {state:'queued',errorCode:old.error_code,retryAt:old.retry_at as Date};
    if(old?.last_attempt_at&&Date.now()-Number(old.last_attempt_at)<60_000) return {state:old.state as string};
    if(old?.window_attempts>=5||old?.window_started_at&&Date.now()-Number(old.window_started_at)>=retryWindowMs) {
      throw new HttpError(409,'audit_mail_retry_exhausted','Check the delivery in the provider before taking further action.');
    }
    if(recipient&&!old?.window_attempts) {
      const {rows:[hold]}=await db.query(`select retry_at,error_code from quack.website_audit_mail
        where mode=$1 and retry_at>now() and error_code in ('daily_quota_exceeded','monthly_quota_exceeded')
        order by retry_at desc limit 1`,[mode]);
      if(hold) {
        await db.query(`insert into quack.website_audit_mail(org_id,audit_id,kind,revision,mode,state,retry_at,error_code,authorised_by)
          values($5,$1,$2,$3,$4,'queued',$6,$7,$8) on conflict (audit_id,kind,revision,mode) do update
          set state='queued',retry_at=excluded.retry_at,error_code=excluded.error_code,
            authorised_by=coalesce(excluded.authorised_by,website_audit_mail.authorised_by)`,
          [...args,prospectAuditOrg,hold.retry_at,hold.error_code,userId??null]);
        return {state:'queued',errorCode:hold.error_code as string,retryAt:hold.retry_at as Date};
      }
    }
    let share=old?.share_id as string|undefined;
    if(kind==='report'&&recipient) {
      if(share) {
        const {rows:[previous]}=await db.query(`select revoked_at,expires_at>now() as active
          from quack.website_audit_shares where id=$1`,[share]);
        if(!previous||previous.revoked_at||!previous.active&&(!old.retry_at||old.window_attempts!==0)) {
          throw new HttpError(409,'audit_mail_share_unavailable','The delivery link is no longer active. Review the delivery record.');
        }
        if(!previous.active) share=undefined;
      }
      if(!share) {
        share=randomUUID();
        await db.query(`insert into quack.website_audit_shares(id,org_id,audit_id,revision,token_digest,created_by,expires_at)
          values($1,$2,$3,$4,$5,$6,now()+interval '7 days')`,
          [share,prospectAuditOrg,id,revision,createHash('sha256').update(tokenFor(share)).digest('hex'),userId]);
        await audit(db,prospectAuditOrg,userId??null,'website_audit.share_created',id,{share,revision});
      }
    }
    if(!recipient&&old?.attempts>0) {
      await db.query(`update quack.website_audit_mail set state='failed',error_code='recipient_not_allowlisted'
        where (audit_id,kind,revision,mode)=($1,$2,$3,$4)`,args);
      return {state:'failed',errorCode:'recipient_not_allowlisted'};
    }
    const current=recipient?'sending':'simulated';
    const errorCode=mode==='staging-test'&&!recipient?'recipient_not_allowlisted':null;
    const url=share?env.auditPublicOrigin+'/audit/shared/'+share+'#'+tokenFor(share):undefined;
    const providerPayload=(email:ReturnType<typeof auditEmailPreview>)=>JSON.stringify({...email,to:recipient,
      from:'Quack Studios <'+env.AUDIT_EMAIL_FROM+'>',reply_to:env.AUDIT_EMAIL_REPLY_TO});
    const digest=(body:string)=>createHash('sha256').update(body).digest('hex');
    const email=auditEmailPreview(request,kind,url,env.PORTAL_ORIGIN+'/');
    let providerBody=recipient?providerPayload(email):undefined;
    let payloadDigest=providerBody?digest(providerBody):null;
    if(old?.window_attempts>0&&old.payload_digest&&old.payload_digest!==payloadDigest) {
      const legacy=recipient?providerPayload(legacyAuditEmail(request,kind,url,env.AUDIT_EMAIL_BRAND_IMAGE_URL)):undefined;
      if(!legacy||digest(legacy)!==old.payload_digest) {
        throw new HttpError(409,'audit_mail_payload_changed','Restore the original email template and sender before retrying this delivery.');
      }
      providerBody=legacy;
      payloadDigest=old.payload_digest;
    }
    await db.query(`insert into quack.website_audit_mail(org_id,audit_id,kind,revision,mode,state,share_id,
      attempts,last_attempt_at,completed_at,error_code,authorised_by,window_started_at,window_attempts,payload_digest)
      values($5,$1,$2,$3,$4,$6,$7,1,now(),case when $6='simulated' then now() end,$8,$9,now(),1,$10)
      on conflict (audit_id,kind,revision,mode) do update set state=excluded.state,attempts=website_audit_mail.attempts+1,
      last_attempt_at=now(),completed_at=excluded.completed_at,error_code=excluded.error_code,share_id=excluded.share_id,
      authorised_by=coalesce(excluded.authorised_by,website_audit_mail.authorised_by),
      window_started_at=coalesce(website_audit_mail.window_started_at,now()),window_attempts=website_audit_mail.window_attempts+1,
      payload_digest=excluded.payload_digest`,[...args,prospectAuditOrg,current,share??null,errorCode,userId??null,payloadDigest]);
    return {state:current,errorCode,recipient,providerBody,earlierAttempts:Number(old?.window_attempts??0),
      windowStartedAt:old?.window_started_at as Date|undefined};
  });
  if(!job.recipient||!job.providerBody||job.state!=='sending') {
    return {state:job.state,...(job.errorCode?{errorCode:job.errorCode}:{}),retryAt:job.retryAt};
  }
  let providerId:string|null=null,errorCode:string|null=null;
  let providerStatus:number|undefined,providerErrorCode:string|undefined;
  try {
    // Gate the exact outbound recipient here, including retries and manual acknowledgement requests.
    if(auditMailProviderRecipient(env,job.recipient,id)!==job.recipient) errorCode='recipient_not_allowlisted';
    else {
      const response=await fetch('https://api.resend.com/emails',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(8000),
        headers:{Authorization:'Bearer '+env.AUDIT_RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':'audit/'+id+'/'+kind+'/'+revision},
        body:job.providerBody});
      providerStatus=response.status;
      const payload=await response.json().catch(()=>null) as {id?:unknown;name?:unknown}|null;
      if(response.ok&&typeof payload?.id==='string'&&/^[\w-]{1,100}$/.test(payload.id)) providerId=payload.id;
      else {
        errorCode=response.status===429?'rate_limited':response.ok?'provider_response':'provider_rejected';
        if(typeof payload?.name==='string'&&resendErrorNames.has(payload.name)) providerErrorCode=payload.name;
      }
    }
  } catch { errorCode='transport_error'; }
  let retryAt=providerStatus===429?quotaReset(providerErrorCode):undefined;
  const safelyDeferred=Boolean(retryAt&&job.earlierAttempts===0);
  if(retryAt&&!safelyDeferred&&(!job.windowStartedAt||Number(retryAt)-Number(job.windowStartedAt)>=retryWindowMs)) {
    retryAt=undefined;
    errorCode='quota_delivery_uncertain';
  } else if(retryAt) errorCode=providerErrorCode!;
  return scoped(async db=>{
    const next=providerId?'accepted':retryAt?'queued':'failed';
    const changed=await db.query(`update quack.website_audit_mail set state=$5,provider_id=$6,error_code=$7,
      completed_at=case when $6::text is not null then now() end,retry_at=$8,
      window_attempts=case when $9 then 0 else window_attempts end,window_started_at=case when $9 then null else window_started_at end
      where (audit_id,kind,revision,mode)=($1,$2,$3,$4) and state='sending' returning audit_id`,
      [...args,next,providerId,errorCode,retryAt??null,safelyDeferred]);
    if(changed.rowCount&&providerId&&kind==='report') {
      await db.query('update quack.website_audit_requests set sent_at=now(),sent_revision=$2,delivery_id=$3 where id=$1 and (sent_revision is null or sent_revision<=$2)',[id,revision,providerId]);
      await audit(db,prospectAuditOrg,userId??null,'website_audit.delivery_confirmed',id,{revision});
    }
    return {state:next,errorCode,providerId,providerStatus,providerErrorCode,retryAt};
  });
}
