import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { InvitationProvisioningError, type Identity, type Sessions } from './auth.js';
import type { Config } from './config.js';
import { audit, HttpError, missing, orgParams, resourceParams, scope, text, transaction, uuid, type Database, type Transaction } from './core.js';
import type { Tenant } from './portal.js';
import { clientInvitation } from './portal-email-messages.mjs';

export const memberRole=z.enum(['owner','admin','member','viewer']);
const link=z.strictObject({id:uuid,token:z.string().regex(/^[a-f0-9]{64}$/)});
const activation=link.extend({password:z.string().min(12).max(128)});
const limited={config:{rateLimit:{max:10,timeWindow:'1 minute'}}};
const digest=(secret:string)=>createHash('sha256').update(secret).digest('hex');
const secret=()=>randomBytes(32).toString('hex');
const live="revoked_at is null and accepted_at is null and expires_at>clock_timestamp()";
const readyRequired=()=>new HttpError(409,'workspace_not_ready','Mark this workspace ready before inviting a client.');
const unavailable=(env:Config)=>new HttpError(503,'invitation_email_unavailable',env.invitationEmailIssue==='invalid_sender'
  ? 'Use a plain email address in the invitation sender setting.' : 'Invitation email configuration is incomplete.');

async function lockWorkspace(db:Transaction,org:string) {
  if (!(await db.query('select id from quack.organisations where id=$1 for update',[org])).rowCount) throw missing();
}
async function workspaceState(db:Transaction,org:string) {
  return (await db.query(`select
    exists(select 1 from quack.memberships where org_id=$1) as active,
    exists(select 1 from quack.invitations where org_id=$1 and delivery_status='sent' and ${live}) as invited,
    exists(select 1 from quack.websites where org_id=$1 and enabled) as "hasWebsite",
    onboarding_ready_at is not null as ready
    from quack.organisations where id=$1`,[org])).rows[0];
}
export async function onboardingStatus(db:Transaction,org:string) {
  const {active,invited,hasWebsite,ready}=await workspaceState(db,org);
  return {state:active?'Active':invited?'Invited':ready?'Ready':'Draft',hasWebsite};
}
async function checkReady(db:Transaction,org:string) {
  const {ready,active}=await workspaceState(db,org);
  if (!ready&&!active) throw readyRequired();
}
async function resolve(db:Transaction,capability:z.infer<typeof link>,lock=false) {
  await scope(db,'invitation_id',capability.id);
  const args=[capability.id,digest(capability.token)];
  const sql=`select id,org_id,email,role,delivery_status from quack.invitations
    where lookup_id=$1 and token_digest=$2 and delivery_status in ('manual','sent') and ${live}`;
  const invitation=(await db.query(sql,args)).rows[0];
  if (!invitation) throw missing();
  await scope(db,'org_id',invitation.org_id);
  if (!lock) {
    if (!(await db.query('select 1 from quack.organisations where id=$1',[invitation.org_id])).rowCount) throw missing();
    return invitation;
  }
  await lockWorkspace(db,invitation.org_id);
  const current=(await db.query(sql,args)).rows[0];
  if (!current) throw missing();
  await checkReady(db,current.org_id);
  return current;
}
async function accountExists(db:Transaction,capability:z.infer<typeof link>) {
  return (await db.query('select quack.invitation_account_exists($1,$2) as present',
    [capability.id,digest(capability.token)])).rows[0].present as boolean;
}
async function accept(db:Transaction,invitation:{id:string;org_id:string;role:string},user:Identity) {
  await db.query('update quack.invitations set accepted_at=now() where id=$1',[invitation.id]);
  await db.query('insert into quack.memberships(org_id,user_id,role) values($1,$2,$3) on conflict do nothing',
    [invitation.org_id,user.id,invitation.role]);
  await audit(db,invitation.org_id,user.id,'Membership invitation accepted',invitation.id);
  return {id:invitation.org_id};
}
const providerError=z.enum(['validation_error','missing_api_key','restricted_api_key','suspended_api_key','invalid_permission',
  'daily_quota_exceeded','monthly_quota_exceeded','rate_limit_exceeded','application_error','service_unavailable',
  'invalid_idempotency_key','invalid_idempotent_request','concurrent_idempotent_requests']);
type DeliveryError='rate_limited'|'quota_exceeded'|'unavailable'|'sender_rejected'|'credentials_rejected'|
  'request_rejected'|'transport_error'|'provider_response';
type Diagnostic={ invitationId:string; stage:'delivery'|'activation'; code:string; providerStatus?:number;
  providerCode?:string; providerMessageId?:string };
export type ReportInvitation=(request:FastifyRequest,diagnostic:Diagnostic)=>void;
type DeliveryOutcome={ error:DeliveryError|null; providerStatus?:number; providerCode?:string; providerMessageId?:string };
function classifyDelivery(status:number,code:string|undefined,message:unknown):DeliveryError {
  if (code==='daily_quota_exceeded'||code==='monthly_quota_exceeded') return 'quota_exceeded';
  if (status===429) return 'rate_limited';
  if (status>=500) return 'unavailable';
  if (status===401||code==='missing_api_key'||code==='restricted_api_key'||code==='suspended_api_key'||
      code==='invalid_permission'||(code==='validation_error'&&typeof message==='string'&&/api key is invalid/i.test(message))) return 'credentials_rejected';
  if (code==='validation_error'&&typeof message==='string'&&
      /domain is not verified|only send testing emails|invalid .{0,4}from|invalid sender/i.test(message)) return 'sender_rejected';
  return 'request_rejected';
}
async function deliver(settings:NonNullable<Config['invitationEmail']>,to:string,name:string,org:string,url:string,attempt:string,assetBase:string):Promise<DeliveryOutcome> {
  const email=clientInvitation(name,org,url,assetBase);
  try {
    const response=await fetch('https://api.resend.com/emails',{
      method:'POST',redirect:'manual',signal:AbortSignal.timeout(8000),
      headers:{Authorization:'Bearer '+settings.key,'Content-Type':'application/json','Idempotency-Key':'quack-invite/'+attempt},
      body:JSON.stringify({from:'Quack Studios <'+settings.from+'>',to:[to],...email})
    });
    const providerStatus=response.status;
    const result: {name?:unknown;message?:unknown;id?:unknown}|null=await response.json().catch(()=>null);
    if (!response.ok) {
      const parsed=providerError.safeParse(result?.name);
      const providerCode=parsed.success?parsed.data:undefined;
      return {error:classifyDelivery(providerStatus,providerCode,result?.message),providerStatus,providerCode};
    }
    if (typeof result?.id!=='string'||!result.id) return {error:'provider_response',providerStatus};
    const providerMessageId=uuid.safeParse(result.id).success?result.id:undefined;
    return {error:null,providerStatus,providerMessageId};
  } catch { return {error:'transport_error'}; }
}

export function invitationRoutes(app:FastifyInstance,tenant:Tenant,pool:Database,env:Config,sessions:Sessions,
  mayGrant:(role:string,context:Parameters<Parameters<Tenant>[3]>[2])=>void,report:ReportInvitation=()=>{}) {
  app.post('/api/orgs/:org/onboarding/ready',limited,request=>{
    const {org}=orgParams.parse(request.params);
    return tenant(request,org,'agency',async (db,user)=>{
      await lockWorkspace(db,org);
      const state=await workspaceState(db,org);
      if (!state.active&&!state.ready) {
        if (!state.hasWebsite) throw new HttpError(409,'website_required','Register an enabled website before marking this workspace ready.');
        await db.query('update quack.organisations set onboarding_ready_at=now() where id=$1',[org]);
        await audit(db,org,user.id,'Workspace marked ready',org);
      }
      return onboardingStatus(db,org);
    });
  });
  app.get('/api/orgs/:org/invitations',request=>{
    const {org}=orgParams.parse(request.params);
    return tenant(request,org,'admin',async db=>({
      ...(await onboardingStatus(db,org)),emailAvailable:!!env.invitationEmail,
      emailConfiguration:env.invitationEmail?null:env.invitationEmailIssue,
      invitations:(await db.query(`select id,email,recipient_name as name,role,delivery_status as delivery,
        delivery_error as "deliveryError",last_delivery_attempt_at as "lastAttemptAt",sent_at as "sentAt",expires_at as "expiresAt",
        case when accepted_at is not null then 'Accepted' when revoked_at is not null then 'Revoked'
          when expires_at<=clock_timestamp() then 'Expired' else 'Pending' end as status
        from quack.invitations where org_id=$1
        order by coalesce(last_delivery_attempt_at,expires_at-interval '72 hours') desc,id limit 100`,[org])).rows
    }));
  });
  // Existing links remain supported. New Draft workspaces cannot issue one.
  app.post('/api/orgs/:org/invitations',limited,(request,reply)=>{
    const {org}=orgParams.parse(request.params);
    const {email,role}=z.strictObject({email:z.email().max(254),role:memberRole}).parse(request.body);
    return tenant(request,org,'admin',async(db,user,context)=>{
      mayGrant(role,context);
      await lockWorkspace(db,org);
      await checkReady(db,org);
      const token=secret();
      const row=(await db.query(`insert into quack.invitations(org_id,email,role,token_digest)
        values($1,$2,$3,$4) returning id,lookup_id,expires_at`,[org,email.toLowerCase(),role,digest(token)])).rows[0];
      await audit(db,org,user.id,'Membership invitation issued',row.id,{role});
      reply.code(201);
      return {url:env.PORTAL_ORIGIN+'/#invite='+row.lookup_id+'.'+token,expiresAt:row.expires_at};
    });
  });
  const inviteInput=z.strictObject({name:text(100),email:z.email().max(254),role:memberRole});
  async function send(request:Parameters<Tenant>[0],org:string,id?:string) {
    const input=id?undefined:inviteInput.parse(request.body);
    const invitation=await tenant(request,org,'admin',async(db,user,context)=>{
      if (!env.invitationEmail) throw unavailable(env);
      await lockWorkspace(db,org);
      await checkReady(db,org);
      const old=id?(await db.query(`select email,recipient_name as name,role from quack.invitations
        where org_id=$1 and id=$2 and accepted_at is null and revoked_at is null`,[org,id])).rows[0]:null;
      if (id&&!old) throw missing();
      const {email,name,role}=input??old;
      const recipient=email.toLowerCase();
      mayGrant(role,context);
      const cooldown=await db.query(`select 1 from quack.invitations where org_id=$1 and email=$2
        and last_delivery_attempt_at>clock_timestamp()-interval '1 minute' limit 1`,[org,recipient]);
      if (cooldown.rowCount) throw new HttpError(429,'invitation_cooldown','Wait one minute before sending another invitation to this address.');
      const {rows:[previous]}=await db.query(`select id
        from quack.invitations where org_id=$1 and email=$2 and revoked_at is null and accepted_at is null
        and expires_at>clock_timestamp()
        order by last_delivery_attempt_at desc nulls last,expires_at desc,id limit 1`,[org,recipient]);
      if (!id&&previous) throw new HttpError(409,'invitation_pending','An invitation already exists for this address. Resend or revoke it below.');
      if (id&&previous&&previous.id!==id) throw new HttpError(409,'invitation_pending','Use the latest outstanding invitation for this address.');
      const token=secret();
      const hash=digest(token);
      const args=[org,recipient,name??'there',role,hash,id];
      const row=(await db.query(id?`update quack.invitations set token_digest=$5,expires_at=now()+interval '72 hours',
        delivery_status='sending',delivery_error=null,last_delivery_attempt_at=now(),sent_at=null,recipient_name=$3
        where org_id=$1 and email=$2 and role=$4 and id=$6 returning id,lookup_id,recipient_name`:
        `insert into quack.invitations(org_id,email,recipient_name,role,token_digest,delivery_status,last_delivery_attempt_at)
          values($1,$2,$3,$4,$5,'sending',now()) returning id,lookup_id,recipient_name`,id?args:args.slice(0,5))).rows[0];
      await audit(db,org,user.id,id?'Invitation resend requested':'Invitation delivery requested',row.id,{role});
      return {row,token,hash,recipient,organisation:context.organisation.name,actor:user.id};
    });
    const {row,token,hash,recipient,organisation,actor}=invitation;
    const {error,...provider}=await deliver(env.invitationEmail!,recipient,row.recipient_name,organisation,
      env.PORTAL_ORIGIN+'/#invite='+row.lookup_id+'.'+token,hash,env.PORTAL_ORIGIN+'/');
    report(request,{invitationId:row.id,stage:'delivery',code:error??'accepted',...provider});
    return transaction(pool,async db=>{
      await scope(db,'org_id',org);
      const delivery=error?'failed':'sent';
      const result=await db.query(`update quack.invitations set delivery_status=$4,delivery_error=$5,
        sent_at=case when $4='sent' then now() end where org_id=$1 and id=$2 and token_digest=$3
        and revoked_at is null and delivery_status='sending' returning id`,[org,row.id,hash,delivery,error]);
      if (!result.rowCount) return {id:row.id,delivery:'superseded'};
      await audit(db,org,actor,error?'Invitation delivery failed':'Invitation email accepted',row.id,error?{code:error,...provider}:provider);
      return {id:row.id,delivery,deliveryError:error};
    });
  }
  app.post('/api/orgs/:org/invitations/send',limited,request=>send(request,orgParams.parse(request.params).org));
  app.post('/api/orgs/:org/invitations/:id/resend',limited,request=>{
    const {org,id}=resourceParams.parse(request.params);
    return send(request,org,id);
  });
  app.post('/api/orgs/:org/invitations/:id/revoke',limited,request=>{
    const {org,id}=resourceParams.parse(request.params);
    return tenant(request,org,'admin',async(db,user,context)=>{
      await lockWorkspace(db,org);
      const row=(await db.query(`select role from quack.invitations where org_id=$1 and id=$2
        and accepted_at is null and revoked_at is null`,[org,id])).rows[0];
      if (!row) throw missing();
      mayGrant(row.role,context);
      await db.query('update quack.invitations set revoked_at=now() where org_id=$1 and id=$2',[org,id]);
      await audit(db,org,user.id,'Invitation revoked',id);
      return {id};
    });
  });
  app.post('/api/invitations/inspect',limited,request=>{
    const capability=link.parse(request.body);
    return transaction(pool,async db=>{
      const row=await resolve(db,capability);
      const needsPassword=row.delivery_status==='sent'&&!(await accountExists(db,capability));
      return {needsPassword};
    });
  });
  app.post('/api/invitations/activate',limited,async(request,reply)=>{
    const {password,...capability}=activation.parse(request.body);
    const result=await transaction(pool,async db=>{
      const row=await resolve(db,capability,true);
      if (row.delivery_status!=='sent') throw missing();
      if (await accountExists(db,capability)) throw new HttpError(409,'invite_sign_in','Sign in with the invited email to join this workspace.');
      let authentication;
      try { authentication=await sessions.activateInvite(row.email,password); }
      catch (error) {
        if (error instanceof InvitationProvisioningError) {
          report(request,{invitationId:row.id,stage:'activation',code:error.reason,providerStatus:error.providerStatus});
        }
        throw error;
      }
      const {session,user}=authentication;
      const workspace=await accept(db,row,user);
      return {workspace,session};
    });
    sessions.issueInviteSession(reply,result.session);
    return result.workspace;
  });
  app.post('/api/invitations/accept',limited,async request=>{
    const capability=link.parse(request.body);
    const user=await sessions.require(request);
    return transaction(pool,async db=>{
      await scope(db,'user_id',user.id);
      const row=await resolve(db,capability,true);
      if (row.email!==user.email) {
        throw new HttpError(row.delivery_status==='manual'?404:403,'invite_account_mismatch',
          'Sign in with the email address that received this invitation.');
      }
      return accept(db,row,user);
    });
  });
}
