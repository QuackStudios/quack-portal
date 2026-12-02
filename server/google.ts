import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, audit, forbidden, missing, orgParams, text, uuid, type Transaction } from './core.js';
import { googleClient, googleProvider, type GoogleClient, type GoogleProvider } from './google-provider.js';
import type { Tenant } from './portal.js';
import type { Config } from './config.js';
import { enquiryReport } from './enquiries.js';

import { agencyGoogleRoutes, enforcePropertyAvailable } from './agency-google.js';

const providerParams=orgParams.extend({provider:googleProvider});
const rangeSchema=z.strictObject({start:z.iso.date(),end:z.iso.date()}).refine(value=>{
  const days=(Date.parse(value.end)-Date.parse(value.start))/86_400_000+1;
  return days>0 && days<=365;
});
export const digest = (value:string) => createHash('sha256').update(value).digest();
export function vault(key:string) {
  const context=(org:string,provider:string)=>Buffer.from('quack-google-v1:'+org+':'+provider);
  const material=Buffer.from(key,'hex');
  return {
    encrypt(value:string,org:string,provider:string) {
      const iv=randomBytes(12);
      const cipher=createCipheriv('aes-256-gcm',material,iv);
      cipher.setAAD(context(org,provider));
      const encrypted=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
      return [iv,cipher.getAuthTag(),encrypted].map(item=>item.toString('base64url')).join('.');
    },
    decrypt(value:string,org:string,provider:string) {
      const [iv,tag,encrypted]=value.split('.').map(item=>Buffer.from(item,'base64url'));
      const cipher=createDecipheriv('aes-256-gcm',material,iv);
      cipher.setAAD(context(org,provider));
      cipher.setAuthTag(tag);
      return Buffer.concat([cipher.update(encrypted),cipher.final()]).toString('utf8');
    }
  };
}
function googleService(env:Config,override?:GoogleClient) {
  const callback=env.PORTAL_ORIGIN+'/api/google/callback';
  const settings=env.google;
  const client=override??(settings?googleClient({id:settings.id,secret:settings.secret,callback}):null);
  const cipher=settings?vault(settings.key):null;
  const configured=()=>{
    if (!client || !cipher) throw new HttpError(503,'google_not_configured','Google authorisation has not been configured.');
    return {client,cipher};
  };
  const agencyClient=override??(env.agencyGoogle?googleClient({...env.agencyGoogle,callback}):null);
  const agencyCipher=env.agencyGoogle?vault(env.agencyGoogle.key):null;
  const agencyConfigured=()=>{
    if (!agencyClient || !agencyCipher) throw new HttpError(503,'agency_google_not_configured','Agency Google authorisation has not been configured.');
    return {client:agencyClient,cipher:agencyCipher};
  };
  async function connection(db:Transaction,org:string,provider:GoogleProvider,allowAgency=false) {
    const row=(await db.query('select external_id,encrypted_refresh,agency_grant,quarantined_at from quack.connections where org_id=$1 and provider=$2 for update',[org,provider])).rows[0];
    if (row?.agency_grant && !allowAgency) throw forbidden();
    if (!row?.encrypted_refresh && !row?.agency_grant) throw new HttpError(409,'google_disconnected','Connect Google before choosing a property or syncing.');
    return row;
  }
  async function refresh(db:Transaction,org:string,provider:GoogleProvider,stored:string) {
    const {client,cipher}=configured();
    const refreshToken=cipher.decrypt(stored,org,provider);
    const response=await client.refresh(refreshToken);
    if (response.refresh_token) await db.query('update quack.connections set encrypted_refresh=$3 where org_id=$1 and provider=$2',
      [org,provider,cipher.encrypt(response.refresh_token,org,provider)]);
    return response.access_token;
  }
  async function sync(db:Transaction,org:string,provider:GoogleProvider,range:z.infer<typeof rangeSchema>,allowAgency:boolean,session:{access?:string}={}) {
    const current=(await db.query('select agency_grant,quarantined_at from quack.connections where org_id=$1 and provider=$2',[org,provider])).rows[0];
    const source=current?.agency_grant;
    if (source && !allowAgency) throw forbidden();
    if (current?.quarantined_at) throw new HttpError(409,'property_quarantined','Reporting is paused while the property assignment is reviewed.');
    const grant=source?await agencyGrant(db):null;
    const row=await connection(db,org,provider,!!source);
    if (Boolean(row.agency_grant)!==Boolean(source)) throw new HttpError(409,'google_connection_changed','The connection changed. Try again.');
    if (row.quarantined_at) throw new HttpError(409,'property_quarantined','Reporting is paused while the property assignment is reviewed.');
    if (!row.external_id) throw new HttpError(409,'property_required','Select a reporting property first.');
    const recent=(await db.query(`select 1 from quack.reporting_snapshots where org_id=$1 and provider=$2 and period_start=$3 and period_end=$4
      and fetched_at>now()-interval '30 minutes'`,[org,provider,range.start,range.end])).rowCount;
    if (recent) return {cached:true};
    const backoff=(await db.query(`select 1 from quack.sync_runs where org_id=$1 and provider=$2 and status='error'
      and created_at>now()-case when error_code='google_quota' then interval '15 minutes' else interval '2 minutes' end limit 1`,[org,provider])).rowCount;
    if (backoff) throw new HttpError(429,'google_backoff','Please wait before retrying this Google connection.');
    let report;
    let failure:HttpError|undefined;
    try {
      const {client}=source?agencyConfigured():configured();
      const access=session.access??=grant?await refreshAgency(db,grant.encrypted_refresh):await refresh(db,org,provider,row.encrypted_refresh);
      report=await client.report(provider,access,row.external_id,range);
    }
    catch (error) { failure=error instanceof HttpError?error:new HttpError(502,'google_sync','Google reporting sync failed.'); }
    await db.query('insert into quack.sync_runs(org_id,provider,period_start,period_end,status,error_code) values($1,$2,$3,$4,$5,$6)',
      [org,provider,range.start,range.end,failure?'error':'success',failure?.code]);
    if (failure) {
      await db.query("update quack.connections set status='error',error_code=$3 where org_id=$1 and provider=$2",[org,provider,failure.code]);
      return {failure};
    }
    await db.query(`insert into quack.reporting_snapshots(org_id,provider,period_start,period_end,payload,fetched_at)
      values($1,$2,$3,$4,$5,clock_timestamp()) on conflict(org_id,provider,period_start,period_end)
      do update set payload=excluded.payload,fetched_at=excluded.fetched_at`,
      [org,provider,range.start,range.end,JSON.stringify(report)]);
    await db.query("update quack.connections set status='connected',error_code=null,last_synced_at=clock_timestamp() where org_id=$1 and provider=$2",[org,provider]);
    return {cached:false};
  }
  async function agencyGrant(db:Transaction) {
    await db.query("select set_config('quack.agency_google','allowed',true)");
    const row=(await db.query('select encrypted_refresh from quack.agency_google_grant where id for update')).rows[0];
    if (!row) throw new HttpError(409,'agency_google_disconnected','Connect the agency Google account first.');
    return row;
  }
  async function refreshAgency(db:Transaction,encrypted:string) {
    const {client,cipher}=agencyConfigured();
    const response=await client.refresh(cipher.decrypt(encrypted,'agency','shared'));
    if (response.refresh_token) await db.query('update quack.agency_google_grant set encrypted_refresh=$1 where id',
      [cipher.encrypt(response.refresh_token,'agency','shared')]);
    return response.access_token;
  }
  async function realtime(db:Transaction,org:string) {
    const unavailable={status:'unavailable',activeUsers:null,fetchedAt:null,errorCode:null};
    const current=(await db.query(`select c.external_id,c.agency_grant from quack.connections c where c.org_id=$1
      and c.provider='ga4' and c.external_id is not null and c.quarantined_at is null
      and (c.agency_grant or c.encrypted_refresh is not null)`,[org])).rows[0];
    if (!current || env.GOOGLE_REALTIME_ENABLED!=='true') return unavailable;
    const cached=async ()=>(await db.query(`select active_users as "activeUsers",fetched_at as "fetchedAt",error_code as "errorCode"
      from quack.google_realtime where org_id=$1 and property_id=$2 and next_attempt_at>now()`,[org,current.external_id])).rows[0];
    const response=(row:{activeUsers:number|null;fetchedAt:Date|null;errorCode:string|null})=>({status:row.errorCode?'stale':'live',...row});
    const existing=await cached();
    if (existing) return response(existing);
    // A transaction lock coalesces simultaneous viewers before any Google request.
    const lock=(await db.query('select pg_try_advisory_xact_lock(681412071,hashtext($1)) as acquired',[org])).rows[0];
    if (!lock.acquired) return {...unavailable,status:'pending'};
    const refreshed=await cached();
    if (refreshed) return response(refreshed);
    let activeUsers:number|null=null;
    let errorCode:string|null=null;
    try {
      const grant=current.agency_grant?await agencyGrant(db):null;
      const row=await connection(db,org,'ga4',!!grant);
      if (row.external_id!==current.external_id || Boolean(row.agency_grant)!==Boolean(current.agency_grant)) return unavailable;
      const access=grant?await refreshAgency(db,grant.encrypted_refresh):await refresh(db,org,'ga4',row.encrypted_refresh);
      const {client}=grant?agencyConfigured():configured();
      activeUsers=await client.realtime(access,row.external_id);
    } catch (error) {
      if (error instanceof HttpError && error.statusCode===409) return unavailable;
      errorCode=error instanceof HttpError?error.code:'google_realtime_failed';
    }
    const delay=errorCode==='google_reauthorise'||errorCode==='google_access'?3600:errorCode==='google_quota'?900:errorCode?300:90;
    const saved=(await db.query(`insert into quack.google_realtime(org_id,property_id,active_users,fetched_at,next_attempt_at,error_code)
      values($1,$2,$3,case when $3::integer is not null then clock_timestamp() end,clock_timestamp()+($4::integer*interval '1 second'),$5)
      on conflict(org_id,provider) do update set property_id=excluded.property_id,
      active_users=coalesce(excluded.active_users,case when google_realtime.property_id=excluded.property_id then google_realtime.active_users end),
      fetched_at=coalesce(excluded.fetched_at,case when google_realtime.property_id=excluded.property_id then google_realtime.fetched_at end),
      next_attempt_at=excluded.next_attempt_at,error_code=excluded.error_code
      returning active_users as "activeUsers",fetched_at as "fetchedAt",error_code as "errorCode"`,
      [org,current.external_id,activeUsers,delay,errorCode])).rows[0];
    return response(saved);
  }
  return {configured,connection,refresh,sync,agencyConfigured,agencyGrant,refreshAgency,realtime};
}
export { googleService };
export function googleRoutes(app:FastifyInstance,tenant:Tenant,env:Config,override?:GoogleClient) {
  const service=googleService(env,override);
  const {configured,connection,refresh,sync}=service;
  agencyGoogleRoutes(app,tenant,env,service);
  const limit={config:{rateLimit:{max:12,timeWindow:'1 minute'}}};
  app.post('/api/orgs/:org/google/:provider/start',limit,request=>{
    const {org,provider}=providerParams.parse(request.params);
    return tenant(request,org,'admin',async (db,user)=>{
      const {client}=configured();
      const existing=(await db.query('select encrypted_refresh,agency_grant from quack.connections where org_id=$1 and provider=$2',[org,provider])).rows[0];
      if (existing?.encrypted_refresh || existing?.agency_grant) throw new HttpError(409,'google_already_connected','Disconnect the current Google account first.');
      const id=randomUUID();
      const state=randomBytes(32).toString('base64url');
      const verifier=randomBytes(32).toString('base64url');
      await db.query('delete from quack.google_oauth_states where org_id=$1 and user_id=$2 and (provider=$3 or expires_at<now())',[org,user.id,provider]);
      await db.query('insert into quack.google_oauth_states(id,org_id,user_id,provider,state_digest,verifier) values($1,$2,$3,$4,$5,$6)',
        [id,org,user.id,provider,digest(state).toString('hex'),verifier]);
      return {url:client.authorisation(provider,[org,provider,id,state].join('.'),digest(verifier).toString('base64url'))};
    });
  });
  app.get('/api/google/callback',limit,(request,reply)=>{
    const input=z.object({code:text(2048).optional(),state:text(350).optional(),error:text(250).optional()}).safeParse(request.query);
    if (!input.success || !input.data.code || !input.data.state || input.data.error) {
      return reply.redirect(env.PORTAL_ORIGIN+'/#google-error',303);
    }
    const params=new URLSearchParams({code:input.data.code,state:input.data.state});
    return reply.redirect(env.PORTAL_ORIGIN+'/#google='+params,303);
  });
  app.post('/api/google/complete',limit,async request=>{
    const {code,state}=z.strictObject({code:text(2048),state:text(350)}).parse(request.body);
    const parsed=z.tuple([uuid,googleProvider,uuid,z.string().regex(/^[A-Za-z0-9_-]{43}$/)]).parse(state.split('.'));
    const [org,provider,id,proof]=parsed;
    const completion=await tenant(request,org,'admin',async (db,user)=>{
      const {client,cipher}=configured();
      const found=(await db.query(`delete from quack.google_oauth_states where id=$1 and org_id=$2 and user_id=$3 and provider=$4
        and state_digest=$5 and expires_at>now() returning verifier`,[id,org,user.id,provider,digest(proof).toString('hex')])).rows[0];
      if (!found) throw missing();
      const existing=(await db.query('select encrypted_refresh,agency_grant from quack.connections where org_id=$1 and provider=$2',[org,provider])).rows[0];
      if (existing?.encrypted_refresh || existing?.agency_grant) throw new HttpError(409,'google_already_connected','Disconnect the current Google account first.');
      let token;
      try { token=await client.exchange(provider,code,found.verifier); }
      catch (error) { return {error:error instanceof HttpError?error:new HttpError(502,'google_exchange','Google authorisation could not be completed.')}; }
      const saved=await db.query(`insert into quack.connections(org_id,provider,status,encrypted_refresh) values($1,$2,'select_property',$3)
        on conflict(org_id,provider) do update set status='select_property',encrypted_refresh=excluded.encrypted_refresh,
        external_id=null,last_synced_at=null,error_code=null where connections.encrypted_refresh is null and connections.agency_grant is null returning provider`,
        [org,provider,cipher.encrypt(token,org,provider)]);
      if (!saved.rowCount) throw new HttpError(409,'google_already_connected','A Google account is already connected.');
      await audit(db,org,user.id,'Google authorisation saved',org,{provider});
      return {org,provider};
    });
    if ('error' in completion) throw completion.error;
    return completion;
  });
  app.get('/api/orgs/:org/google/:provider/properties',limit,request=>{
    const {org,provider}=providerParams.parse(request.params);
    return tenant(request,org,'admin',async db=>{
      const {client}=configured();
      const row=await connection(db,org,provider);
      return client.discover(provider,await refresh(db,org,provider,row.encrypted_refresh));
    });
  });
  app.put('/api/orgs/:org/google/:provider/property',limit,request=>{
    const {org,provider}=providerParams.parse(request.params);
    const {property}=z.strictObject({property:text(400)}).parse(request.body);
    return tenant(request,org,'admin',async (db,user)=>{
      const {client}=configured();
      const row=await connection(db,org,provider);
      const properties=await client.discover(provider,await refresh(db,org,provider,row.encrypted_refresh));
      if (!properties.some(item=>item.id===property)) throw missing();
      if (row.external_id!==property) await db.query('delete from quack.reporting_snapshots where org_id=$1 and provider=$2',[org,provider]);
      await enforcePropertyAvailable(db.query(`update quack.connections set external_id=$3,status='connected',error_code=null,
        last_synced_at=case when external_id=$3 then last_synced_at else null end where org_id=$1 and provider=$2`,[org,provider,property]));
      await audit(db,org,user.id,'Google property linked',org,{provider});
      return {provider};
    });
  });
  app.delete('/api/orgs/:org/google/:provider',limit,request=>{
    const {org,provider}=providerParams.parse(request.params);
    return tenant(request,org,'admin',async (db,user)=>{
      const {client,cipher}=configured();
      const row=await connection(db,org,provider);
      await client.revoke(cipher.decrypt(row.encrypted_refresh,org,provider));
      await db.query('delete from quack.connections where org_id=$1 and provider=$2',[org,provider]);
      await audit(db,org,user.id,'Google connection revoked',org,{provider});
      return {provider};
    });
  });
  app.post('/api/orgs/:org/google/:provider/sync',limit,async request=>{
    const {org,provider}=providerParams.parse(request.params);
    const range=rangeSchema.parse(request.body);
    const result=await tenant(request,org,'admin',(db,_user,context)=>sync(db,org,provider,range,context.agency==='agency_admin'));
    if (result.failure) throw result.failure;
    return result;
  });
  app.get('/api/orgs/:org/reports',request=>{
    const {org}=orgParams.parse(request.params);
    const {rolling,...dates}=z.object({start:z.string(),end:z.string(),rolling:z.literal('1').optional()}).strict().parse(request.query);
    const range=rangeSchema.parse(dates);
    return tenant(request,org,'read',async (db,_user,context)=>{
      const rows=(await db.query(`select distinct on (s.provider) s.provider,s.payload,s.fetched_at as "fetchedAt",
        c.external_id as "propertyId",c.last_synced_at as "lastSyncedAt",s.period_end=$3::date as exact,c.status,c.error_code as "errorCode"
        from quack.reporting_snapshots s join quack.connections c on (c.org_id,c.provider)=(s.org_id,s.provider)
        where s.org_id=$1 and s.period_end-s.period_start=$3::date-$2::date
          and s.period_end between $3::date-(case when $4 then 3 else 0 end) and $3::date
        order by s.provider,s.period_end desc`,[org,range.start,range.end,rolling==='1'])).rows;
      const revision=(await db.query('select updated_at::text as version from quack.enquiries where org_id=$1 order by updated_at desc limit 1',[org])).rows[0];
      return {reports:rows.map(row=>({...row,dataThrough:latestProviderDate(row.payload),finalised:row.provider==='gsc'})),
        enquiries:await enquiryReport(db,org,range,context.organisation),enquiryVersion:revision?.version??null};
    });
  });
  app.get('/api/orgs/:org/google/ga4/realtime',limit,request=>{
    const {org}=orgParams.parse(request.params);
    return tenant(request,org,'read',db=>service.realtime(db,org));
  });
}

export function latestProviderDate(payload:{points?:Array<{date?:string;keys?:string[]}>}) {
  return payload.points?.reduce<string|null>((latest,row)=>{
    const date=row.date??row.keys?.[0];
    return date && /^\d{4}-\d{2}-\d{2}$/.test(date) && (!latest||date>latest)?date:latest;
  },null)??null;
}
