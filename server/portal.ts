import { randomUUID } from 'node:crypto';
import { prospectAuditOrg } from './audit-scope.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { PROFILES } from '../src/domain.mjs';
import type { Identity, Sessions } from './auth.js';
import type { Config } from './config.js';
import { agencyRole, audit, authorise, forbidden, HttpError, missing, orgParams, resourceParams, scope, text, transaction, uuid,
  type Access, type Database, type Transaction } from './core.js';
import { enquiryRoutes, siteSecret, signedOnboardingTest } from './enquiries.js';
import { googleRoutes, latestProviderDate } from './google.js';
import type { GoogleClient } from './google-provider.js';
import { insightRoutes, type InsightInterpreter } from './insights.js';
import { invitationRoutes, memberRole, onboardingStatus, type ReportInvitation } from './invitations.js';
import { crmRoutes, crmWorkspaceStatus } from './crm.js';

export type Services = { pool: Database; env: Config; sessions: Sessions; google?: GoogleClient; interpreter?:InsightInterpreter;
  reportInvitation?:ReportInvitation };
type Context = Awaited<ReturnType<typeof authorise>>;
export type Tenant = <T>(request: FastifyRequest, org: string, access: Access,
  run: (db: Transaction, user: Identity, context: Context) => Promise<T>) => Promise<T>;
const profile = z.strictObject({ required:text(45), reviewThreshold:z.number().int().min(1).max(50), minSource:z.number().int().min(3).max(100) });
const supportStatus = z.enum(['Submitted','In progress','Resolved']);
const organisation = z.strictObject({
  name:text(70), kind:z.enum(['trade','venue','shop']),
  domain:z.url({protocol:/^https?$/}).max(250),
  timezone:text(80).refine(value => { try { new Intl.DateTimeFormat('en-AU',{timeZone:value}); return true; } catch { return false; } }).default('Australia/Brisbane'),
  currency:z.string().regex(/^[A-Z]{3}$/).default('AUD')
});
const requestColumns = `r.id,r.type,r.subject,r.details,r.status,r.created_at as "createdAt",r.service_id as "serviceId",
  array(select m.body from quack.request_messages m where (m.org_id,m.request_id)=(r.org_id,r.id)
        order by m.created_at,m.id) as replies`;
function mayGrant(role: string, context: Context) {
  if (context.agency === 'agency_admin' || context.role === 'owner') return;
  if (role === 'owner' || role === 'admin' || context.role !== 'admin') throw forbidden();
}

export function portalRoutes(app: FastifyInstance, { pool, env, sessions,google,interpreter,reportInvitation }: Services) {
  const signed = async <T>(request: FastifyRequest, run: (db:Transaction,user:Identity) => Promise<T>) => {
    const user=await sessions.require(request);
    return transaction(pool,async db => {
      await scope(db,'user_id',user.id);
      return run(db,user);
    });
  };
  const tenant:Tenant = (request,org,access,run) => signed(request,async (db,user) =>
    run(db,user,await authorise(db,user.id,org,access)));
  enquiryRoutes(app,tenant);
  googleRoutes(app,tenant,env,google);
  insightRoutes(app,tenant,env,interpreter);
  invitationRoutes(app,tenant,pool,env,sessions,mayGrant,reportInvitation);
  crmRoutes(app,tenant,pool,env);

  app.get('/api/me',request => signed(request,async (db,user) => {
    const agency=await agencyRole(db,user.id);
    const result=await db.query(`select o.id,o.name,o.kind,o.timezone,o.currency,m.role
      from quack.organisations o left join quack.memberships m on m.org_id=o.id and m.user_id=$1 where o.id<>$2 order by lower(o.name),o.id`,[user.id,prospectAuditOrg]);
    const prefs=(await db.query('select theme from quack.user_preferences where user_id=$1',[user.id])).rows[0];
    return { user,agency,organisations:result.rows,theme:prefs?.theme??'dark' };
  }));
  app.put('/api/me/preferences',request => signed(request,async (db,user) => {
    const { theme }=z.strictObject({ theme:z.enum(['dark','light']) }).parse(request.body);
    await db.query('insert into quack.user_preferences(user_id,theme) values($1,$2) on conflict(user_id) do update set theme=excluded.theme',[user.id,theme]);
    return { theme };
  }));
  app.post('/api/agency/organisations', (request,reply) => signed(request,async (db,user) => {
    if (await agencyRole(db,user.id)!=='agency_admin') throw forbidden();
    const body=organisation.parse(request.body);
    const org=randomUUID();
    await scope(db,'org_id',org);
    await db.query('insert into quack.organisations(id,name,kind,timezone,currency,required) values($1,$2,$3,$4,$5,$6)',
      [org,body.name,body.kind,body.timezone,body.currency,PROFILES[body.kind].field]);
    const website=(await db.query('insert into quack.websites(org_id,domain) values($1,$2) returning id',[org,new URL(body.domain).hostname])).rows[0];
    await audit(db,org,user.id,'Workspace created',org);
    reply.code(201);
    return { id:org,websiteId:website.id };
  }));
  app.get('/api/agency/google-sync-failures',request=>signed(request,async (db,user)=>{
    if (await agencyRole(db,user.id)!=='agency_admin') throw forbidden();
    return (await db.query(`select org_id as "orgId",organisation,provider,error_code as "errorCode",last_attempt_at as "lastAttemptAt",
      next_sync_at as "nextSyncAt",last_synced_at as "lastSyncedAt" from quack.google_sync_failures()`)).rows;
  }));
  app.get('/api/orgs/:org/workspace', request => {
    const { org }=orgParams.parse(request.params);
    return tenant(request,org,'read',async (db,_user,context) => {
      const organisation=context.organisation;
      const websites=(await db.query('select id,domain,enabled,case when $2 then last_test_at end as "lastTestAt" from quack.websites where org_id=$1 order by domain',[org,context.agency==='agency_admin'])).rows;
      const viewer=context.role==='viewer'&&!context.agency;
      const requests=viewer?[]:(await db.query(`select ${requestColumns} from quack.requests r where r.org_id=$1 order by r.created_at desc,r.id limit 200`,[org])).rows;
      const history=viewer?[]:(await db.query('select action,target_id as target,created_at as at from quack.audit_events where org_id=$1 order by created_at desc,id limit 100',[org])).rows;
      const projects=(await db.query('select id,name,status,description,milestones,updated_at as "updatedAt" from quack.projects where org_id=$1 order by updated_at desc,id limit 100',[org])).rows;
      const services=(await db.query(`select s.id,s.name,s.description,e.status from quack.service_catalogue s
        left join quack.entitlements e on e.service_id=s.id and e.org_id=$1 order by s.name`,[org])).rows;
      const connections=(await db.query(`select c.provider,case when c.quarantined_at is not null then 'error' else c.status end as status,
        case when c.quarantined_at is not null then 'property_quarantined' else c.error_code end as "errorCode",
        c.last_synced_at as "lastSyncedAt",r.created_at as "lastAttemptAt",
        case when c.external_id is not null and c.quarantined_at is null and c.status in ('connected','error')
          and ((c.agency_grant and $3) or (c.encrypted_refresh is not null and $4)) then c.auto_sync_due_at end as "nextSyncAt",
        (c.provider='ga4' and c.external_id is not null and c.quarantined_at is null
          and ((c.agency_grant and $3) or (c.encrypted_refresh is not null and $4)) and $5) is true as "realtimeEnabled",
        s.payloads,coalesce(c.agency_grant,false) as "agencyManaged",case when $2 then c.external_id end as "propertyId"
        from quack.connections c
        left join lateral (select created_at from quack.sync_runs where org_id=c.org_id and provider=c.provider
          order by created_at desc limit 1) r on c.quarantined_at is null
        left join lateral (select jsonb_agg(recent.payload) as payloads from (select payload from quack.reporting_snapshots
          where org_id=c.org_id and provider=c.provider order by period_end desc,fetched_at desc limit 4) recent) s on c.quarantined_at is null
        where c.org_id=$1`,[org,context.agency==='agency_admin',!!env.agencyGoogle,!!env.google,env.GOOGLE_REALTIME_ENABLED==='true'])).rows
        .map(({payloads,...connection})=>({...connection,dataThrough:payloads?.map(latestProviderDate).filter(Boolean).sort().at(-1)??null,
          finalised:connection.provider==='gsc'}));
      const feedback=(await db.query('select insight,period_end::text as "periodEnd",state from quack.insight_feedback where org_id=$1',[org])).rows;
      return { websites,requests,history,projects,services,connections,feedback,interpretationEnabled:!!env.ai,
        crm:await crmWorkspaceStatus(db,org,!viewer,!!context.agency),
        onboarding:context.agency==='agency_admin'?await onboardingStatus(db,org):undefined,
        profile:{ required:organisation.required,reviewThreshold:organisation.review_threshold,minSource:organisation.min_source } };
    });
  });
  app.put('/api/orgs/:org/profile',request => {
    const { org }=orgParams.parse(request.params);
    const body=profile.parse(request.body);
    return tenant(request,org,'admin',async (db,user) => {
      await db.query('update quack.organisations set required=$2,review_threshold=$3,min_source=$4 where id=$1',
        [org,body.required,body.reviewThreshold,body.minSource]);
      await audit(db,org,user.id,'Qualification settings updated',org);
      return body;
    });
  });
  app.put('/api/orgs/:org/settings', request => {
    const {org}=orgParams.parse(request.params);
    const body=organisation.omit({domain:true}).parse(request.body);
    return tenant(request,org,'admin',async (db,user)=>{
      await db.query('update quack.organisations set name=$2,kind=$3,timezone=$4,currency=$5 where id=$1',
        [org,body.name,body.kind,body.timezone,body.currency]);
      await audit(db,org,user.id,'Workspace settings updated',org);
      return {id:org};
    });
  });
  app.post('/api/orgs/:org/websites', (request,reply) => {
    const {org}=orgParams.parse(request.params);
    const {domain}=organisation.pick({domain:true}).parse(request.body);
    return tenant(request,org,'agency',async (db,user)=>{
      const website=(await db.query('insert into quack.websites(org_id,domain) values($1,$2) on conflict(org_id,domain) do nothing returning id',
        [org,new URL(domain).hostname])).rows[0];
      if (!website) throw new HttpError(409,'website_exists','This domain is already registered.');
      await audit(db,org,user.id,'Website registered',website.id);
      reply.code(201);
      return {id:website.id};
    });
  });
  app.post('/api/orgs/:org/websites/:id/test',{config:{rateLimit:{max:12,timeWindow:'1 minute'}}},async request => {
    const {org,id}=resourceParams.parse(request.params);
    const key=await tenant(request,org,'agency',async db=>{
      const site=(await db.query('select secret_version from quack.websites where org_id=$1 and id=$2 and enabled',[org,id])).rows[0];
      if (!site) throw missing();
      return siteSecret(env.INGESTION_MASTER_KEY,id,site.secret_version);
    });
    return signedOnboardingTest(pool,env,id,key);
  });
  app.get('/api/orgs/:org/members',request => {
    const { org }=orgParams.parse(request.params);
    return tenant(request,org,'admin',async db =>
      (await db.query('select user_id as "userId",role,created_at as "createdAt" from quack.memberships where org_id=$1 order by created_at',[org])).rows);
  });
  app.put('/api/orgs/:org/members/:id', request => {
    const {org,id}=resourceParams.parse(request.params);
    const {role}=z.strictObject({role:memberRole.exclude(['owner'])}).parse(request.body);
    return tenant(request,org,'admin',async (db,user,context)=>{
      const old=(await db.query('select role from quack.memberships where org_id=$1 and user_id=$2',[org,id])).rows[0];
      if (!old) throw missing();
      if (id===user.id || old.role==='owner') throw forbidden();
      mayGrant(old.role,context);
      mayGrant(role,context);
      if (role==='viewer') await db.query('update quack.enquiries set assigned_user=null where org_id=$1 and assigned_user=$2',[org,id]);
      await db.query('update quack.memberships set role=$3 where org_id=$1 and user_id=$2',[org,id,role]);
      await audit(db,org,user.id,'Member role updated',id,{priorRole:old.role,role});
      return {id,role};
    });
  });
  app.delete('/api/orgs/:org/members/:id', (request,reply) => {
    const { org,id }=resourceParams.parse(request.params);
    return tenant(request,org,'admin',async (db,user,context) => {
      const member=(await db.query('select role from quack.memberships where org_id=$1 and user_id=$2',[org,id])).rows[0];
      if (!member) throw missing();
      if (member.role==='owner' || id===user.id) throw forbidden();
      mayGrant(member.role,context);
      await db.query('update quack.enquiries set assigned_user=null where org_id=$1 and assigned_user=$2',[org,id]);
      await db.query('delete from quack.memberships where org_id=$1 and user_id=$2',[org,id]);
      await audit(db,org,user.id,'Member removed',id);
      reply.code(204);
      return null;
    });
  });
  app.post('/api/orgs/:org/requests',(request,reply) => {
    const { org }=orgParams.parse(request.params);
    const body=z.strictObject({
      type:z.enum(['Website change','Technical support','General request','Service upgrade']),
      subject:text(100),details:text(2500),serviceId:text(50).optional()
    }).refine(data=>!data.serviceId || data.type==='Service upgrade').parse(request.body);
    return tenant(request,org,'write',async (db,user) => {
      if (body.serviceId && !(await db.query('select 1 from quack.service_catalogue where id=$1',[body.serviceId])).rowCount) throw missing();
      const item=(await db.query(`insert into quack.requests(org_id,creator_id,type,subject,details,service_id)
        values($1,$2,$3,$4,$5,$6) returning id`,[org,user.id,body.type,body.subject,body.details,body.serviceId])).rows[0];
      await audit(db,org,user.id,'Request created',item.id);
      reply.code(201);
      return item;
    });
  });
  app.patch('/api/orgs/:org/requests/:id',request => {
    const { org,id }=resourceParams.parse(request.params);
    const body=z.strictObject({ status:supportStatus.optional(),reply:text(1500).optional() }).refine(data=>data.status || data.reply).parse(request.body);
    return tenant(request,org,'write',async (db,user,context) => {
      if (body.status && !context.agency) throw forbidden();
      const result=await db.query('update quack.requests set status=coalesce($3,status) where org_id=$1 and id=$2 returning id',[org,id,body.status]);
      if (!result.rowCount) throw missing();
      if (body.reply) await db.query('insert into quack.request_messages(org_id,request_id,author_id,body) values($1,$2,$3,$4)',[org,id,user.id,body.reply]);
      await audit(db,org,user.id,'Request updated',id,{ status:body.status,replyAdded:!!body.reply });
      return { id };
    });
  });
  app.put('/api/orgs/:org/insight-feedback',request => {
    const { org }=orgParams.parse(request.params);
    const body=z.strictObject({ insight:z.enum(['backlog','source']),periodEnd:z.iso.date(),state:z.enum(['reviewed','dismissed']) }).parse(request.body);
    return tenant(request,org,'read',async (db,user) => {
      await db.query(`insert into quack.insight_feedback(org_id,user_id,insight,period_end,state) values($1,$2,$3,$4,$5)
        on conflict(org_id,user_id,insight,period_end) do update set state=excluded.state`,[org,user.id,body.insight,body.periodEnd,body.state]);
      return body;
    });
  });
  app.put('/api/orgs/:org/entitlements/:service',request => {
    const { org,service }=orgParams.extend({ service:text(50) }).parse(request.params);
    const { status }=z.strictObject({ status:z.enum(['Active','Paused']) }).parse(request.body);
    return tenant(request,org,'agency',async (db,user) => {
      if (!(await db.query('select 1 from quack.service_catalogue where id=$1',[service])).rowCount) throw missing();
      await db.query(`insert into quack.entitlements(org_id,service_id,status) values($1,$2,$3)
        on conflict(org_id,service_id) do update set status=excluded.status`,[org,service,status]);
      await audit(db,org,user.id,'Service entitlement updated',org,{ service,status });
      return { service,status };
    });
  });
  app.put('/api/orgs/:org/projects/:id',request => {
    const { org,id }=resourceParams.parse(request.params);
    const body=z.strictObject({ name:text(100),description:text(2500),status:z.enum(['Planned','In progress','Complete']),
      milestones:z.array(z.strictObject({ name:text(100),complete:z.boolean() })).max(30).default([]) }).parse(request.body);
    return tenant(request,org,'agency',async (db,user) => {
      const saved=await db.query(`insert into quack.projects(org_id,id,name,description,status,milestones) values($1,$2,$3,$4,$5,$6)
        on conflict(org_id,id) do update set name=excluded.name,description=excluded.description,status=excluded.status,
        milestones=excluded.milestones,updated_at=now() where projects.org_id=excluded.org_id returning id`,
      [org,id,body.name,body.description,body.status,JSON.stringify(body.milestones)]);
      if (!saved.rowCount) throw missing();
      await audit(db,org,user.id,'Project updated',id);
      return { id };
    });
  });
}
