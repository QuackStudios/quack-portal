import { proRateLimit, submitPro, updatePro } from './audit-pro.js';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { sessions } from './auth.js';
import type { Config } from './config.js';
import { clientReport, delivery, deliveryImages, edits, parseReport, reviseReport } from './audit-contract.js';
import { auditShareRoutes } from './audit-shares.js';
import { auditEmailPreview, auditMailHistory, auditMailMode, auditMailProviderRecipient, deliverAuditMail } from './audit-mail.js';
import { auditEvidenceAllowed, auditEvidenceSql, wakeAuditMake } from './audit-workflow.js';
import { prospectAuditOrg, prospectAuditSite } from './audit-scope.js';
import { agencyRole, audit, authorise, forbidden, HttpError, missing, orgParams, resourceParams, scope, transaction, uuid,
  type Database, type Transaction } from './core.js';

const images = resourceParams.extend({ variant:z.enum(['approved','draft']), view:z.enum(['desktop','mobile','service','contact']) });
const revisionModel = z.object({revision:z.coerce.number().int().positive()});
const approveModel = z.strictObject({revision:z.number().int().positive(), evidenceChecked:z.literal(true),
  recommendationsChecked:z.literal(true), previewChecked:z.literal(true)});
const ingestParams = resourceParams.extend({site:uuid});
const cache = { 'X-Robots-Tag':'noindex, nofollow, noarchive', 'Cache-Control':'private, no-store' };
const locked = () => new HttpError(409,'audit_revision_conflict','This draft has changed or was approved. Reload to get the current revision.');
const apiRoot = '/api/orgs/:org';
const ingestPath = apiRoot + '/audit-ingest/:site/:id';
export const auditMachinePath = /^\/api\/orgs\/[\da-f-]{36}\/audit-ingest\/[\da-f-]{36}\/[\da-f-]{36}$/i;

export function auditRoutes(app:FastifyInstance, pool:Database, env:Config, session:ReturnType<typeof sessions>, readAsset:(file:string)=>Promise<Buffer>) {
  async function access<T>(request:FastifyRequest, org:string, internal:boolean, run:(db:Transaction,user:string)=>Promise<T>) {
    const user = await session.require(request);
    return transaction(pool,async db => {
      await scope(db,'user_id',user.id);
      const context = await authorise(db,user.id,org,'read',true);
      if (internal && !context.agency) throw forbidden();
      return run(db,user.id);
    });
  }

  auditShareRoutes(app,pool,env,access,readAsset);

  const view = z.enum(['desktop','mobile','service','contact']);
  const queueQuery = z.object({status:z.enum(['requested','generating','draft','failed','approved','sent','archived']).optional(),
    q:z.string().trim().max(120).default(''),sort:z.enum(['newest','oldest']).default('newest'),page:z.coerce.number().int().min(1).max(10000).default(1)});
  const manageLink = apiRoot + '/audit-review/:id/workspace-link';
  const linked = apiRoot + '/audits/linked/:id';
  const htmlRoute = (path:string) => app.get(path,async (_request,reply) =>
    reply.headers(cache).type('text/html; charset=utf-8').send(await readAsset('audit.html')));
  app.get('/agency/audits',(_request,reply)=>reply.headers(cache).redirect('/#audit-desk',303));
  app.get('/orgs/:org/audits',(request,reply)=>{
    const {org}=orgParams.parse(request.params);
    return reply.headers(cache).redirect('/#approved-reports/'+org,303);
  });
  htmlRoute('/orgs/:org/audits/linked/:id');
  htmlRoute('/agency/audits/pro');

  app.get('/api/agency/audits',async (request,reply) => {
    reply.headers(cache);
    const {status,page,q,sort}=queueQuery.parse(request.query);
    const user=await session.require(request);
    return transaction(pool,async db => {
      await scope(db,'user_id',user.id);
      if (!await agencyRole(db,user.id)) throw forbidden();
      const {rows}=await db.query('select * from quack.agency_audit_desk($1,$2,$3,$4)',[status??null,q,sort==='oldest',(page-1)*50]);
      const counts=(await db.query(`select org_id,audit_id,count(*)::int as count from quack.website_audit_pro_requests
        where audit_id=any($1::uuid[]) group by org_id,audit_id`,[rows.slice(0,50).map(row=>row.id)])).rows;
      const countsByAudit=new Map(counts.map(row=>[row.org_id+'/'+row.audit_id,row.count]));
      const audits=rows.slice(0,50).map(row=>row.status==='requested'&&
        !auditEvidenceAllowed(env,row.id,row.website_url,row.email)?{...row,status:'pending_evidence'}:row);
      return {audits:audits.map(row=>({...row,proRequests:countsByAudit.get(row.org_id+'/'+row.id)??0})),hasMore:rows.length>50,prospectOrgId:prospectAuditOrg};
    });
  });
  const requestRoute=apiRoot+'/audit-review/:id/request';
  app.post(requestRoute+'/retry',async request=>{
    const {org,id}=resourceParams.parse(request.params);
    const evidence=auditEvidenceSql(env,1);
    const changed=await access(request,org,true,async (db,user)=>{
      if(org!==prospectAuditOrg) throw missing();
      const result=await db.query(`update quack.website_audit_requests r set dispatched_at=null,dispatched_count=0 where id=$1
        and ${evidence.where}
        and archived_at is null and ((r.dispatched_at is null and not exists(select 1 from quack.website_audit_drafts d
          where (d.org_id,d.id)=(r.org_id,r.id) and d.status in ('draft','approved')))
        or exists(select 1 from quack.website_audit_drafts d where (d.org_id,d.id)=(r.org_id,r.id)
           and d.status='failed' and d.updated_at>=coalesce(r.dispatched_at,r.created_at))
        or r.dispatched_at<now()-interval '30 minutes' and not exists
           (select 1 from quack.website_audit_drafts d where (d.org_id,d.id)=(r.org_id,r.id) and d.status in ('draft','approved')))
        returning id`,[id,...evidence.params]);
      if(!result.rowCount) throw new HttpError(409,'audit_retry_unavailable','Generation is unavailable for this request.');
      await audit(db,org,user,'website_audit.requeued',id);
      return true;
    });
    const wakeAccepted=changed&&env.AUDIT_MAKE_WAKE_URL?await wakeAuditMake(pool,env,id):null;
    return {status:'queued',wakeAccepted};
  });
  app.put(requestRoute+'/archive',request=>{
    const {org,id}=resourceParams.parse(request.params);
    const {archived}=z.strictObject({archived:z.boolean()}).parse(request.body);
    return access(request,org,true,async(db,user)=>{
      if(org!==prospectAuditOrg) throw missing();
      if(await agencyRole(db,user)!=='agency_admin') throw forbidden();
      const result=await db.query(`update quack.website_audit_requests set archived_at=case when $2 then coalesce(archived_at,now()) end
        where id=$1 returning id`,[id,archived]);
      if(!result.rowCount) throw missing();
      await audit(db,org,user,archived?'website_audit.archived':'website_audit.restored',id);
      return {archived};
    });
  });
  app.get(requestRoute+'/email',request=>{
    const {org,id}=resourceParams.parse(request.params);
    return access(request,org,true,async db=>{
      if(org!==prospectAuditOrg) throw missing();
      const {rows:[row]}=await db.query('select name,first_name,business_name,email,sent_at,sent_revision,archived_at from quack.website_audit_requests where id=$1',[id]);
      if(!row) throw missing();
      const {rows:[approved]}=await db.query('select revision from quack.website_audit_snapshots where org_id=$1 and id=$2 order by revision desc limit 1',[org,id]);
      return {revision:approved?.revision??null,mode:auditMailMode(env,id),sentAt:row.sent_revision===approved?.revision ? row.sent_at : null,archivedAt:row.archived_at,
        stagingRecipientAllowed:env.AUDIT_EMAIL_MODE==='staging-test'?Boolean(auditMailProviderRecipient(env,row.email)):undefined,
        preview:approved?auditEmailPreview(row,'report',undefined,env.PORTAL_ORIGIN+'/'):null,history:await auditMailHistory(db,id)};
    });
  });
  app.post(requestRoute+'/email',{config:{rateLimit:{max:10,timeWindow:'1 minute'}}},async request=>{
    const {org,id}=resourceParams.parse(request.params);
    const {revision}=z.strictObject({revision:z.number().int().positive(),confirmed:z.literal(true)}).parse(request.body);
    const user=await access(request,org,true,async (_db,user)=>{
      if(org!==prospectAuditOrg) throw missing();
      return user;
    });
    return deliverAuditMail(pool,env,id,'report',revision,user);
  });

  async function manageWorkspace<T>(request:FastifyRequest,run:(db:Transaction,user:string,org:string,id:string,revision:number)=>Promise<T>) {
    const {org,id}=resourceParams.parse(request.params);
    return access(request,org,true,async (db,user) => {
      if (await agencyRole(db,user)!=='agency_admin') throw forbidden();
      if (org.toLowerCase()!==prospectAuditOrg) throw missing();
      const {rows:[snapshot]}=await db.query('select revision from quack.website_audit_snapshots where org_id=$1 and id=$2 order by revision desc limit 1',[org,id]);
      if (!snapshot) throw missing();
      return run(db,user,org,id,snapshot.revision);
    });
  }
  app.get(manageLink,async (request,reply) => {
    reply.headers(cache);
    return manageWorkspace(request,async (db,_user,org,id) => {
      const {rows:[row]}=await db.query(
        'select l.id,l.client_org_id as "workspaceId",o.name,o.archived_at as "archivedAt" '+
        'from quack.website_audit_workspace_links l left join quack.organisations o on o.id=l.client_org_id '+
        'where l.source_org_id=$1 and l.audit_id=$2',[org,id]);
      return {link:row??null};
    });
  });
  app.post(manageLink,async (request,reply) => {
    reply.headers(cache);
    const {workspaceId}=z.strictObject({workspaceId:uuid}).parse(request.body);
    return manageWorkspace(request,async (db,user,org,id,revision) => {
      if (workspaceId.toLowerCase()===prospectAuditOrg) throw missing();
      if (!(await db.query('select id from quack.organisations where id=$1',[workspaceId])).rowCount) throw missing();
      const {rows:[row]}=await db.query(
        'insert into quack.website_audit_workspace_links(source_org_id,audit_id,revision,client_org_id,created_by) '+
        'values($1,$2,$3,$4,$5) on conflict (source_org_id,audit_id) do nothing returning id',[org,id,revision,workspaceId,user]);
      if (!row) throw new HttpError(409,'audit_workspace_link_exists','Remove the current association before linking another workspace.');
      await audit(db,org,user,'website_audit.workspace_linked',id,{workspaceId,revision});
      return reply.code(201).send({id:row.id,workspaceId});
    });
  });
  app.delete(manageLink,async (request,reply) => {
    reply.headers(cache);
    const {linkId}=z.strictObject({linkId:uuid}).parse(request.body);
    await manageWorkspace(request,async (db,user,org,id) => {
      const {rows:[row]}=await db.query(
        'delete from quack.website_audit_workspace_links where source_org_id=$1 and audit_id=$2 and id=$3 returning client_org_id',
        [org,id,linkId]);
      if (!row) throw missing();
      await audit(db,org,user,'website_audit.workspace_unlinked',id,{workspaceId:row.client_org_id});
    });
    return reply.code(204).send();
  });
  app.get(linked,async (request,reply) => {
    reply.headers(cache);
    const {org,id}=resourceParams.parse(request.params);
    return access(request,org,false,async db => {
      const {rows:[row]}=await db.query('select revision,payload from quack.linked_audit_snapshot($1,$2,null,null)',[org,id]);
      if (!row) throw missing();
      return {status:'approved',revision:row.revision,report:clientReport(row.payload,'/api/orgs/'+org+'/audits/linked/'+id,row.revision)};
    });
  });
  app.get(linked + '/images/:view',async (request,reply) => {
    const {org,id,view:capture}=resourceParams.extend({view}).parse(request.params);
    const {revision}=revisionModel.parse(request.query);
    const result=await access(request,org,false,async db => {
      const {rows:[row]}=await db.query('select content from quack.linked_audit_snapshot($1,$2,$3,$4)',[org,id,capture,revision]);
      if (!row) throw missing();
      return row.content as Buffer;
    });
    return reply.headers(cache).type('image/png').send(result);
  });

  for (const internal of [false,true]) {
    const section = internal ? 'audit-review' : 'audits';
    const table = internal ? 'website_audit_drafts' : 'website_audit_snapshots';
    const resource = apiRoot + '/' + section + '/:id';
    const html = '/orgs/:org/' + section;
    for (const page of [...(internal?[html]:[]),html + '/:id',...(internal ? [html + '/:id/preview'] : [])]) {
      app.get(page,async (request,reply) => {
        orgParams.parse(request.params);
        return reply.headers(cache).type('text/html; charset=utf-8').send(await readAsset('audit.html'));
      });
    }
    app.get(apiRoot + '/' + section,async (request,reply) => {
      const {org} = orgParams.parse(request.params);
      reply.headers(cache);
      return access(request,org,internal,async db => ({
        audits:(await db.query('select id,name,' + (internal ? 'status,updated_at' : "'approved' as status,approved_at as updated_at") +
          (internal ? '' : ',false as linked')+' from quack.' + table + ' where org_id=$1' + (internal ? '' : ' and revision=(select max(s.revision) from quack.website_audit_snapshots s where s.org_id=website_audit_snapshots.org_id and s.id=website_audit_snapshots.id)') +
          (internal ? '' : " union all select id,name,'approved' as status,updated_at,true as linked from quack.linked_audit_metadata($1)") +
          ' order by updated_at desc,id limit 100',[org])).rows
      }));
    });
    for (const endpoint of [resource,...(internal ? [resource + '/preview'] : [])]) app.get(endpoint,async (request,reply) => {
      const {org,id} = resourceParams.parse(request.params);
      const preview = endpoint.endsWith('/preview');
      reply.headers(cache);
      return access(request,org,internal,async (db,user) => {
        const details=internal&&!preview&&org.toLowerCase()===prospectAuditOrg?(await db.query(`select name,first_name as "firstName",
          last_name as "lastName",business_name as "businessName",email,phone,message,consent,archived_at as "archivedAt",website_url as "websiteUrl",
          created_at as "createdAt",dispatched_at as "dispatchedAt",dispatched_count as "attempts",sent_at as "sentAt",
          make_wake_at as "makeWakeAt",make_wake_state as "makeWakeState",
          crm_contact_id as "contactId",crm_opportunity_id as "opportunityId",crm_error_code as "crmError",
          crm_sent_at as "crmSentAt" from quack.website_audit_requests where id=$1`,[id])).rows[0]:null;
        const acknowledgement=details?(await db.query(`select state,error_code as "errorCode",retry_at as "retryAt"
          from quack.website_audit_mail where audit_id=$1 and kind='acknowledgement' order by created_at desc limit 1`,[id])).rows[0]:null;
        const intake=details?{...details,acknowledgement,canArchive:await agencyRole(db,user)==='agency_admin'}:null;
        const requested=!internal && (request.query as {revision?:unknown}).revision!==undefined ? revisionModel.parse(request.query).revision : null;
        if (requested && !await agencyRole(db,user)) throw forbidden();
        const {rows:[row]} = await db.query('select payload,revision,name,' + (internal ? 'status,stage' : "'approved' as status,null as stage") +
          ' from quack.' + table + ' where org_id=$1 and id=$2 and ($3::int is null or revision=$3) order by revision desc limit 1',[org,id,requested]);
        if (!row && intake) return {status:!intake.dispatchedAt?
          (auditEvidenceAllowed(env,id,intake.websiteUrl,intake.email)?'requested':'pending_evidence'):
          intake.attempts>=5&&Date.now()-Number(intake.dispatchedAt)>1_800_000?'dispatch_exhausted':'generating',name:intake.name,intake};
        if (!row || (preview && row.status !== 'draft')) throw missing();
        if (row.status === 'failed') return { status:row.status,name:row.name,stage:row.stage,intake };
        const path = '/api/orgs/' + org + '/audits/' + id + (internal && row.status === 'draft' ? '/draft' : '/approved');
        const proRequests=internal&&!preview?(await db.query(`select count(*)::int as count from quack.website_audit_pro_requests
          where org_id=$1 and audit_id=$2`,[org,id])).rows[0].count:0;
        return { status:row.status, revision:row.revision, proRequests, report:clientReport(row.payload,path,row.revision),
          ...(internal && !preview ? {
            intake,
            canLinkWorkspace:org.toLowerCase()===prospectAuditOrg && await agencyRole(db,user)==='agency_admin',
            ...(row.status==='draft' ? {sourceEvidence:row.payload.evidence, measuredEvidence:row.payload.measured_evidence, corrections:row.payload.corrections} : {})
          } : {}) };
      });
    });
  }

  app.get(apiRoot + '/audits/:id/:variant/images/:view',async (request,reply) => {
    const {org,id,variant,view} = images.parse(request.params);
    const {revision} = revisionModel.parse(request.query);
    const internal = variant === 'draft';
    const result = await access(request,org,internal,async db => {
      const table = internal ? 'website_audit_drafts' : 'website_audit_snapshots';
      const {rows:[row]} = await db.query(
        'select i.content from quack.website_audit_images i join quack.' + table +
        ' r using (org_id,id) where i.org_id=$1 and i.id=$2 and i.view_name=$3 and r.revision=$4 ' +
        "and i.sha256=r.payload->'images'->$3->>'sha256'" + (internal ? " and r.status='draft'" : ''),
        [org,id,view,revision]);
      if (!row) throw missing();
      return row.content as Buffer;
    });
    return reply.headers(cache).type('image/png').send(result);
  });

  for (const [path, mode] of [[linked,'linked'],[apiRoot+'/audits/:id','direct']]) {
    app.post(path+'/pro-request',proRateLimit,async (request,reply) => {
      reply.headers(cache);
      const {org,id}=resourceParams.parse(request.params);
      return access(request,org,false,db => submitPro(db,mode,id,org,null,request.body));
    });
  }

  app.get('/api/agency/audit-pro-requests',async (request,reply) => {
    reply.headers(cache);
    const user=await session.require(request);
    const {page}=queueQuery.parse(request.query);
    return transaction(pool,async db => {
      await scope(db,'user_id',user.id);
      if (!await agencyRole(db,user.id)) throw forbidden();
      const {rows}=await db.query('select * from quack.website_audit_pro_requests order by created_at desc,id limit 51 offset $1',[(page-1)*50]);
      return {requests:rows.slice(0,50),hasMore:rows.length>50};
    });
  });
  app.patch('/api/agency/audit-pro-requests/:id',async (request,reply) => {
    reply.headers(cache);
    const user=await session.require(request);
    const {id}=z.object({id:uuid}).parse(request.params);
    return transaction(pool,async db => {
      await scope(db,'user_id',user.id);
      if (!await agencyRole(db,user.id)) throw forbidden();
      return updatePro(db,id,request.body);
    });
  });

  app.get(apiRoot+'/audit-review/:id/history',async (request,reply) => {
    reply.headers(cache);
    const {org,id}=resourceParams.parse(request.params);
    const {revision}=z.object({revision:z.coerce.number().int().positive().optional()}).parse(request.query);
    return access(request,org,true,async db => {
      if (!revision) return {revisions:(await db.query(`select revision,revised_by,captured_at from quack.website_audit_review_history
        where org_id=$1 and audit_id=$2 order by revision desc limit 100`,[org,id])).rows};
      const {rows:[row]}=await db.query(`select payload,revised_by,captured_at from quack.website_audit_review_history
        where org_id=$1 and audit_id=$2 and revision=$3`,[org,id,revision]);
      if (!row) throw missing();
      return row;
    });
  });

  app.post(apiRoot+'/audit-review/:id/reopen',async (request,reply) => {
    reply.headers(cache);
    const {org,id}=resourceParams.parse(request.params);
    const {revision}=revisionModel.parse(request.body);
    return access(request,org,true,async (db,user) => {
      const {rowCount}=await db.query(`update quack.website_audit_drafts set status='draft',revision=revision+1,
        updated_at=now() where org_id=$1 and id=$2 and revision=$3 and status='approved'`,[org,id,revision]);
      if (!rowCount) throw locked();
      await audit(db,org,user,'website_audit.reopened',id,{revision:revision+1});
      return {revision:revision+1};
    });
  });

  app.patch(apiRoot + '/audit-review/:id',{bodyLimit:1_500_000},async (request,reply) => {
    const {org,id} = resourceParams.parse(request.params);
    const parsed = edits.safeParse(request.body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new HttpError(422,'audit_contract_invalid','Check ' + (issue.path.join('.') || 'the audit draft') + '. ' + issue.message);
    }
    const {revision,...update} = parsed.data;
    reply.headers(cache);
    return access(request,org,true,async (db,user) => {
      const {rows:[row]} = await db.query('select status,revision,payload from quack.website_audit_drafts where org_id=$1 and id=$2 for update',[org,id]);
      if (!row) throw missing();
      if (row.status !== 'draft' || row.revision !== revision) throw locked();
      const payload = reviseReport(row.payload,update,user);
      await db.query(`insert into quack.website_audit_review_history(org_id,audit_id,revision,payload)
        values($1,$2,$3,$4) on conflict do nothing`,[org,id,revision,row.payload]);
      await db.query(`insert into quack.website_audit_review_history(org_id,audit_id,revision,payload,revised_by)
        values($1,$2,$3,$4,$5)`,[org,id,revision+1,payload,user]);
      await db.query('update quack.website_audit_drafts set payload=$3,name=$4,revision=revision+1,updated_at=now() where org_id=$1 and id=$2',[org,id,payload,payload.client_name]);
      await audit(db,org,user,'website_audit.revised',id,{revision:revision+1});
      return {revision:revision+1};
    });
  });

  app.post(apiRoot + '/audit-review/:id/approve',async (request,reply) => {
    const {org,id} = resourceParams.parse(request.params);
    const {revision} = approveModel.parse(request.body);
    reply.headers(cache);
    return access(request,org,true,async (db,user) => {
      const {rows:[row]} = await db.query('select status,revision,payload,name from quack.website_audit_drafts where org_id=$1 and id=$2 for update',[org,id]);
      if (!row) throw missing();
      if (row.status === 'approved' && row.revision === revision) return {revision,status:'approved'};
      if (row.status !== 'draft' || row.revision !== revision) throw locked();
      const payload = parseReport(row.payload,true);
      await db.query('insert into quack.website_audit_snapshots(org_id,id,revision,name,payload,approved_by) values($1,$2,$3,$4,$5,$6)',
        [org,id,revision,row.name,payload,user]);
      await db.query("update quack.website_audit_drafts set status='approved',updated_at=now() where org_id=$1 and id=$2",[org,id]);
      await audit(db,org,user,'website_audit.approved',id,{revision});
      return {revision,status:'approved'};
    });
  });

  app.post(ingestPath,{
    bodyLimit:13_500_000,
    config:{rateLimit:{max:12,timeWindow:'1 minute'}},
    onRequest:async (request,reply) => {
      reply.headers(cache);
      const header = request.headers.authorization;
      if (!env.AUDIT_INGEST_KEY) throw missing();
      if (!header || !/^Bearer [a-fA-F0-9]{64}$/.test(header) ||
        !timingSafeEqual(Buffer.from(header.slice(7),'hex'),Buffer.from(env.AUDIT_INGEST_KEY,'hex'))) throw forbidden();
    }
  },async (request,reply) => {
    const {org,site,id} = ingestParams.parse(request.params);
    const prospect = org.toLowerCase()===prospectAuditOrg && site.toLowerCase()===prospectAuditSite;
    const parsed = delivery.safeParse(request.body);
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path.join('.') || 'delivery';
      throw new HttpError(400,'invalid_input','Check the audit delivery field '+field+'.');
    }
    const body = parsed.data;
    const report = body.status === 'draft' ? parseReport(body.report) : null;
    if (report && (report.audit_id !== id || report.strategy.reviewed_annotations.length)) {
      throw new HttpError(422,'audit_contract_invalid','Audit ID must match the route and new drafts must arrive without approved boxes.');
    }
    const files = body.status === 'draft' && report ? deliveryImages(report,body.image_bytes) : [];
    const claimId=request.headers['x-audit-claim-id'];
    if(claimId!==undefined&&(!prospect||typeof claimId!=='string'||!/^\d{16}$/.test(claimId))) {
      throw new HttpError(400,'invalid_input','Check the audit claim identifier.');
    }
    const bodyHash = createHash('sha256').update(JSON.stringify(claimId?[claimId,request.body]:request.body)).digest('hex');
    const result = await transaction(pool,async db => {
      await scope(db,'org_id',org);
      await scope(db,'audit_ingest_org',org);
      const {rows:[workspace]} = await db.query('select id from quack.organisations where id=$1',[org]);
      const {rows:[website]} = await db.query('select domain from quack.websites where org_id=$1 and id=$2 and enabled',[org,site]);
      if (!workspace || (!prospect && !website)) throw missing();
      if (!prospect && report && new URL(report.website_url).hostname.toLowerCase().replace(/^www\./,'') !== website.domain.toLowerCase().replace(/^www\./,'')) {
        throw new HttpError(422,'audit_site_mismatch','The report URL must match the workspace’s registered website.');
      }
      if (prospect) {
        const intake=(await db.query(`select website_url,archived_at,dispatched_at,
          (extract(epoch from dispatched_at)*1000000)::bigint::text as claim_id
          from quack.website_audit_requests where id=$1 for update`,[id])).rows[0];
        const host=(value:string)=>new URL(value).hostname.toLowerCase().replace(/^www\./,'');
        if(intake?.archived_at) throw new HttpError(409,'audit_archived','The prospect request is archived.');
        if(claimId&&claimId!==intake?.claim_id) {
          const {rows:[previous]}=await db.query('select status,revision,delivery_hash from quack.website_audit_drafts where org_id=$1 and id=$2 order by revision desc limit 1',[org,id]);
          if(previous?.delivery_hash===bodyHash) return {status:previous.status,revision:previous.revision,replayed:true};
          throw new HttpError(409,'audit_claim_stale','Use the current claim when delivering an audit result.');
        }
        if(env.auditProductionHost&&!intake?.dispatched_at) throw new HttpError(409,'audit_claim_required','Claim the production request before delivering a result.');
        if(intake&&report&&host(intake.website_url)!==host(report.website_url)) throw new HttpError(422,'audit_site_mismatch','The report URL must match the audit request.');
      }
      const name = report?.client_name ?? (prospect ? 'Prospect audit' : website.domain);
      const stage = body.status === 'failed' ? body.failure_stage : null;
      const inserted = await db.query(
        'insert into quack.website_audit_drafts(org_id,id,name,status,stage,payload,delivery_hash) values($1,$2,$3,$4,$5,$6,$7) on conflict do nothing',
        [org,id,name,body.status,stage,report,bodyHash]);
      if (!inserted.rowCount) {
        const {rows:[current]} = await db.query('select status,revision,delivery_hash from quack.website_audit_drafts where org_id=$1 and id=$2 for update',[org,id]);
        if (current.delivery_hash === bodyHash) return {status:current.status,revision:current.revision,replayed:true};
        if (current.status !== 'failed') throw locked();
        await db.query('update quack.website_audit_drafts set name=$3,status=$4,stage=$5,payload=$6,delivery_hash=$7,updated_at=now() where org_id=$1 and id=$2',
          [org,id,name,body.status,stage,report,bodyHash]);
      }
      for (const file of files) await db.query('insert into quack.website_audit_images(org_id,id,view_name,sha256,content) values($1,$2,$3,$4,$5)',
        [org,id,file.key,file.sha256,file.bytes]);
      if(claimId&&body.status==='failed') await db.query(`update quack.website_audit_requests
        set dispatched_at=dispatched_at-interval '30 minutes' where id=$1`,[id]);
      await audit(db,org,null,'website_audit.'+body.status,id);
      return {status:body.status,revision:1,replayed:false};
    });
    return reply.code(result.replayed ? 200 : 201).send(result);
  });
}
