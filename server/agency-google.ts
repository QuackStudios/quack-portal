import { randomBytes,randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit,HttpError,missing,orgParams,text,uuid,type Transaction } from './core.js';
import { googleProvider } from './google-provider.js';
import { digest,type googleService } from './google.js';
import type { Config } from './config.js';
import type { Tenant } from './portal.js';

export async function enforcePropertyAvailable<T>(write:Promise<T>) {
  try { return await write; }
  catch (error) {
    const dbError=error as {code?:string;constraint?:string};
    if (dbError.code==='23505' && dbError.constraint==='google_property_workspace') {
      throw new HttpError(409,'property_assigned','That property is already linked to a workspace.');
    }
    throw error;
  }
}
const enableAgency = (db:Transaction) => db.query("select set_config('quack.agency_google','allowed',true)");
const normaliseHost=(hostname:string)=>hostname.toLowerCase().replace(/^www\./,'');
function urlHost(value?:string) {
  try {
    const url=new URL(value??'');
    if (url.protocol==='https:' || url.protocol==='http:') return normaliseHost(url.hostname);
  } catch {}
  return undefined;
}
const providerParams=orgParams.extend({provider:googleProvider});
export function agencyGoogleRoutes(app:FastifyInstance,tenant:Tenant,env:Config,service:ReturnType<typeof googleService>) {
  const base='/api/orgs/:org/agency-google';
  const limit={config:{rateLimit:{max:12,timeWindow:'1 minute'}}};
  app.get(base,request=>{
    const {org}=orgParams.parse(request.params);
    return tenant(request,org,'agency',async db=>{
      await enableAgency(db);
      const row=(await db.query('select connected_at from quack.agency_google_grant where id')).rows[0];
      return {configured:!!env.agencyGoogle,connectedAt:row?.connected_at??null};
    });
  });
  app.post(base+'/start',limit,request=>{
    const {org}=orgParams.parse(request.params);
    return tenant(request,org,'agency',async (db,user)=>{
      const {client}=service.agencyConfigured();
      await enableAgency(db);
      if ((await db.query('select 1 from quack.agency_google_grant where id')).rowCount) {
        throw new HttpError(409,'agency_google_connected','The agency account is already connected.');
      }
      const id=randomUUID(), proof=randomBytes(32).toString('base64url'), verifier=randomBytes(32).toString('base64url');
      await db.query('delete from quack.agency_google_states where user_id=$1',[user.id]);
      await db.query('insert into quack.agency_google_states(id,user_id,state_digest,verifier) values($1,$2,$3,$4)',
        [id,user.id,digest(org+'.'+proof).toString('hex'),verifier]);
      return {url:client.authorisation('agency',['agency',org,id,proof].join('.'),digest(verifier).toString('base64url'))};
    });
  });
  app.post('/api/agency/google/complete',limit,async request=>{
    const {state,code}=z.strictObject({state:text(350),code:text(2048)}).parse(request.body);
    const [,org,id,proof]=z.tuple([z.literal('agency'),uuid,uuid,z.string().regex(/^[A-Za-z0-9_-]{43}$/)]).parse(state.split('.'));
    const result=await tenant(request,org,'agency',async (db,user)=>{
      const {client,cipher}=service.agencyConfigured();
      await enableAgency(db);
      await db.query('select pg_advisory_xact_lock(681412069)');
      const found=(await db.query(`delete from quack.agency_google_states where id=$1 and user_id=$2 and state_digest=$3
        and expires_at>now() returning verifier`,[id,user.id,digest(org+'.'+proof).toString('hex')])).rows[0];
      if (!found) throw missing();
      if ((await db.query('select 1 from quack.agency_google_grant where id')).rowCount) {
        throw new HttpError(409,'agency_google_connected','The agency account is already connected.');
      }
      let token;
      try { token=await client.exchange('agency',code,found.verifier); }
      catch (error) { return {error:error instanceof HttpError?error:new HttpError(502,'google_exchange','Google authorisation could not be completed.')}; }
      await db.query('insert into quack.agency_google_grant(encrypted_refresh) values($1)',[cipher.encrypt(token,'agency','shared')]);
      await audit(db,org,user.id,'Agency Google account connected',org);
      return {org};
    });
    if ('error' in result) throw result.error;
    return result;
  });
  app.get(base+'/:provider/properties',limit,request=>{
    const {org,provider}=providerParams.parse(request.params);
    return tenant(request,org,'agency',async db=>{
      const {client}=service.agencyConfigured();
      const grant=await service.agencyGrant(db);
      return client.discover(provider,await service.refreshAgency(db,grant.encrypted_refresh));
    });
  });
  app.put(base+'/:provider/property',limit,request=>{
    const {org,provider}=providerParams.parse(request.params);
    const {property}=z.strictObject({property:text(400)}).parse(request.body);
    return tenant(request,org,'agency',async (db,user)=>{
      const {client}=service.agencyConfigured();
      const grant=await service.agencyGrant(db);
      const current=(await db.query('select external_id,agency_grant,quarantined_at from quack.connections where org_id=$1 and provider=$2',[org,provider])).rows[0];
      if (current?.quarantined_at) throw new HttpError(409,'property_quarantined','This assignment is under review and its history is protected.');
      if (current && !current.agency_grant) throw new HttpError(409,'client_google_connected','Disconnect the workspace Google connection before assigning an agency property.');
      const access=await service.refreshAgency(db,grant.encrypted_refresh);
      const authorised=await client.discover(provider,access);
      if (!authorised.some(item=>item.id===property)) throw missing();
      const registered=(await db.query('select domain from quack.websites where org_id=$1 and enabled',[org])).rows;
      const hosts=new Set(registered.map(site=>normaliseHost(site.domain)));
      const matches=async ()=>{
        if (provider==='gsc') {
          const host=property.startsWith('sc-domain:')?normaliseHost(property.slice('sc-domain:'.length)):urlHost(property);
          return host!==undefined&&hosts.has(host);
        }
        const ga=await client.inspectGA4(access,property);
        return ga.name===property&&ga.streams.length>0&&ga.streams.every(stream=>{
          const host=urlHost(stream.webStreamData?.defaultUri);
          return stream.type==='WEB_DATA_STREAM'&&host!==undefined&&hosts.has(host);
        });
      };
      if (!await matches()) throw new HttpError(422,'property_website_mismatch','This reporting property does not match the workspace’s enabled websites. Check its web streams or verified domain.');
      if (current?.external_id===property) return {provider};
      const assigned=await enforcePropertyAvailable(db.query(`insert into quack.connections(org_id,provider,external_id,status,agency_grant)
        values($1,$2,$3,'connected',true) on conflict(org_id,provider) do update set external_id=excluded.external_id,
        status='connected',error_code=null,last_synced_at=null where connections.agency_grant returning provider`,[org,provider,property]));
      if (!assigned.rowCount) throw new HttpError(409,'client_google_connected','The workspace already has a Google connection.');
      if (current) {
        await db.query('delete from quack.reporting_snapshots where org_id=$1 and provider=$2',[org,provider]);
        await db.query('delete from quack.sync_runs where org_id=$1 and provider=$2',[org,provider]);
      }
      await audit(db,org,user.id,'Agency Google property assigned',org,{provider,property});
      return {provider};
    });
  });
  app.delete(base+'/:provider/property',limit,request=>{
    const {org,provider}=providerParams.parse(request.params);
    return tenant(request,org,'agency',async (db,user)=>{
      const existing=(await db.query('select quarantined_at from quack.connections where org_id=$1 and provider=$2',[org,provider])).rows[0];
      if (existing?.quarantined_at) throw new HttpError(409,'property_quarantined','This assignment is under review and its history is protected.');
      const removed=await db.query('delete from quack.connections where org_id=$1 and provider=$2 and agency_grant',[org,provider]);
      if (!removed.rowCount) throw missing();
      await audit(db,org,user.id,'Agency Google property unlinked',org,{provider});
      return {provider};
    });
  });
  app.delete(base,limit,request=>{
    const {org}=orgParams.parse(request.params);
    return tenant(request,org,'agency',async (db,user)=>{
      const {client,cipher}=service.agencyConfigured();
      const grant=await service.agencyGrant(db);
      await client.revoke(cipher.decrypt(grant.encrypted_refresh,'agency','shared'));
      await db.query('delete from quack.agency_google_grant where id');
      await audit(db,org,user.id,'Agency Google account revoked',org);
      return {revoked:true};
    });
  });
}
