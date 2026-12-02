import {createCipheriv,createDecipheriv,randomBytes,randomUUID} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import type {Config} from './config.js';
import {audit,forbidden,HttpError,missing,orgParams,text,scope,transaction,type Database,type Transaction} from './core.js';
import type {Tenant} from './portal.js';
import {crmProviders,CrmFailure,recordId,type CrmPipeline,type CrmRecords,type ProviderName,type CrmCapabilities} from './crm-provider.js';

const providerName=z.enum(['highlevel']);
const route='/api/orgs/:org/crm';
const limit={config:{rateLimit:{max:12,timeWindow:'1 minute'}}};
const credentialParams=z.strictObject({provider:providerName,accountId:recordId});
const mapping=z.strictObject({pipelineId:recordId,requestedStageId:recordId,sentStageId:recordId,preparationStageId:recordId.optional()});
type Mapping=z.infer<typeof mapping>;
type Connection={provider:ProviderName;account_id:string;account_name:string;encrypted_token:string;client_access:boolean;
  audit_mapping:Mapping|null;pipelines:CrmPipeline[];capabilities:CrmCapabilities;revision:string;sync_id:string|null;
  last_attempt_at:Date|null;last_synced_at:Date|null;retry_after:Date|null;error_code:string|null};
const statusFields='provider,account_id,account_name,client_access,audit_mapping,pipelines,capabilities,revision,sync_id,last_attempt_at,last_synced_at,retry_after,error_code';
const unavailable=()=>new HttpError(503,'crm_not_configured','CRM credentials are not configured on the portal host.');
const conflict=()=>new HttpError(409,'crm_connection_changed','The CRM connection changed. Reload and try again.');
const noConnection=()=>new HttpError(409,'crm_disconnected','Connect a CRM to this workspace first.');
const snapshot=async(db:Transaction,org:string)=>(await db.query<{records:CrmRecords}>('select records from quack.crm_snapshots where org_id=$1',[org])).rows[0]?.records;
const readConnection=async(db:Transaction,org:string,lock=false)=>(await db.query<Connection>(
  'select '+statusFields+' from quack.crm_connections where org_id=$1'+(lock?' for update':''),[org])).rows[0];

function tokenCipher(env:Config,org:string,provider:ProviderName,accountId:string) {
  if(!env.CRM_TOKEN_KEY) throw unavailable();
  const key=Buffer.from(env.CRM_TOKEN_KEY,'hex');
  const aad=Buffer.from('quack-crm-v1:'+org+':'+provider+':'+accountId);
  return {
    encrypt(token:string) {
      const iv=randomBytes(12);
      const cipher=createCipheriv('aes-256-gcm',key,iv).setAAD(aad);
      const body=Buffer.concat([cipher.update(token,'utf8'),cipher.final()]);
      return [iv,cipher.getAuthTag(),body].map(part=>part.toString('base64url')).join('.');
    },
    decrypt(token:string) {
      try {
        const [iv,tag,body]=token.split('.').map(part=>Buffer.from(part,'base64url'));
        const cipher=createDecipheriv('aes-256-gcm',key,iv).setAAD(aad).setAuthTag(tag);
        return Buffer.concat([cipher.update(body),cipher.final()]).toString('utf8');
      } catch { throw new CrmFailure('crm_secret_unavailable','The CRM credential could not be read. Reconnect this workspace.',503); }
    }
  };
}
export const auditCrmWriteAvailable=(env:Config)=>Boolean(env.AUDIT_CRM_ORG_ID&&(
  env.CRM_AUDIT_WRITE_MODE==='live'||env.CRM_AUDIT_WRITE_MODE==='staging-test'&&env.crmAuditTest&&env.CRM_AUDIT_HIGHLEVEL_TOKEN||env.NODE_ENV!=='production'&&
  env.CRM_TEST_WRITE_ORG===env.AUDIT_CRM_ORG_ID&&env.CRM_TEST_WRITE_LOCATION));

export async function crmAccount(db:Transaction,env:Config,org:string,purpose:'read'|'audit-write'|'audit-preflight'='read') {
  const connection=(await db.query<Connection>('select '+statusFields+',encrypted_token from quack.crm_connections where org_id=$1'+
    (purpose==='audit-write'?' for share':''),[org])).rows[0];
  if(!connection) throw noConnection();
  const provider=crmProviders[connection.provider]();
  if(purpose!=='read') {
    const staging=env.CRM_AUDIT_WRITE_MODE==='staging-test'||purpose==='audit-preflight'&&Boolean(env.crmAuditTest);
    const live=env.CRM_AUDIT_WRITE_MODE==='live'||purpose==='audit-preflight'&&!staging&&env.auditProductionHost;
    const location=staging?env.crmAuditTest?.locationId:live?env.CRM_AUDIT_WRITE_LOCATION:env.CRM_TEST_WRITE_LOCATION;
    const allowed=purpose==='audit-preflight'?Boolean((staging||live)&&env.CRM_AUDIT_HIGHLEVEL_TOKEN):auditCrmWriteAvailable(env);
    if(!allowed||org!==env.AUDIT_CRM_ORG_ID||connection.account_id!==location) {
      throw new HttpError(409,'crm_writes_disabled','Audit CRM writes require the authorised workspace and location.');
    }
    if((live||staging)&&tokenCipher(env,org,connection.provider,connection.account_id).decrypt(connection.encrypted_token)===env.CRM_AUDIT_HIGHLEVEL_TOKEN) {
      throw new HttpError(409,'crm_test_credential_reused','Use a separate private integration token for audit CRM writes.');
    }
    if(live||staging) return {connection,provider,credential:{accountId:connection.account_id,token:env.CRM_AUDIT_HIGHLEVEL_TOKEN!}};
  }
  return {connection,provider,credential:{accountId:connection.account_id,
    token:tokenCipher(env,org,connection.provider,connection.account_id).decrypt(connection.encrypted_token)}};
}
export function validateCrmStage(pipelines:CrmPipeline[],pipelineId:string,stageId:string) {
  if(!pipelines.find(p=>p.id===pipelineId)?.stages.some(stage=>stage.id===stageId)) {
    throw new HttpError(422,'crm_stage_invalid','Select a stage in the mapped CRM pipeline.');
  }
}

export function validateAuditCrmMapping(pipelines:CrmPipeline[],target:Mapping) {
  const stages=[target.requestedStageId,target.sentStageId,...(target.preparationStageId?[target.preparationStageId]:[])];
  if(new Set(stages).size!==stages.length) throw new HttpError(422,'crm_stage_invalid','Choose distinct audit stages.');
  for(const stage of stages) validateCrmStage(pipelines,target.pipelineId,stage);
}
function state(row?:Connection) {
  return row?{provider:row.provider,capabilities:row.capabilities,lastAttemptAt:row.last_attempt_at,lastSyncedAt:row.last_synced_at,
    retryAfter:row.retry_after,errorCode:row.error_code,status:row.sync_id&&Date.now()-Number(row.last_attempt_at)<240_000
      ?'syncing':row.error_code?'error':row.last_synced_at?'connected':'pending'}:{status:'disconnected'};
}
export async function crmWorkspaceStatus(db:Transaction,org:string,visible:boolean,agency:boolean) {
  if(!visible) return {status:'unavailable'};
  const row=await readConnection(db,org);
  return row&&!row.client_access&&!agency?{status:'unavailable'}:state(row);
}
const query=z.object({tab:z.enum(['overview','contacts','pipeline']).default('overview'),q:z.string().trim().max(100).default(''),
  filter:z.string().max(100).optional(),pipeline:recordId.optional(),owner:recordId.optional(),
  from:z.iso.date().optional(),to:z.iso.date().optional(),page:z.coerce.number().int().min(1).max(500).default(1),
  days:z.coerce.number().int().min(1).max(365).default(30)});
const asDay=(date:string,format:Intl.DateTimeFormat)=>{
  const p=Object.fromEntries(format.formatToParts(new Date(date)).map(({type,value})=>[type,value]));
  return p.year+'-'+p.month+'-'+p.day;
};
export function crmMetrics(data:CrmRecords,days:number,timezone:string,now=new Date()) {
  const format=new Intl.DateTimeFormat('en-AU',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'});
  const end=asDay(now.toISOString(),format);
  const window=Array.from({length:days},(_,index)=>{
    const date=new Date(Date.parse(end+'T00:00:00Z')-(days-index-1)*86_400_000).toISOString().slice(0,10);
    return {date,count:0};
  });
  const dates=new Map(window.map(row=>[row.date,row]));
  const sources=new Map<string,number>();
  for(const contact of data.contacts) {
    const intake=contact.createdAt&&dates.get(asDay(contact.createdAt,format));
    if(!intake) continue;
    intake.count++;
    const source=contact.source||'Unattributed';
    sources.set(source,(sources.get(source)??0)+1);
  }
  const opportunities=data.opportunities.filter(row=>row.createdAt&&dates.has(asDay(row.createdAt,format)));
  const won=opportunities.filter(row=>row.status==='won');
  const lost=opportunities.filter(row=>row.status==='lost');
  const totalValue=(rows:CrmRecords['opportunities'])=>rows.length===0?0:rows.every(row=>row.value!==null)
    ?rows.reduce((sum,row)=>sum+(row.value??0),0):null;
  const activity=[
    ...data.contacts.filter(row=>row.updatedAt).map(row=>({id:row.id,kind:'contact',label:row.name,at:row.updatedAt!})),
    ...data.opportunities.filter(row=>row.updatedAt).map(row=>({id:row.id,kind:'opportunity',label:row.name,at:row.updatedAt!}))
  ].sort((a,b)=>b.at.localeCompare(a.at)).slice(0,6);
  return {contacts:window.reduce((sum,item)=>sum+item.count,0),opportunities:opportunities.length,won:won.length,lost:lost.length,
    openValue:totalValue(opportunities.filter(row=>row.status==='open')),wonValue:totalValue(won),
    winRate:won.length+lost.length?won.length/(won.length+lost.length):null,window,
    sources:[...sources].sort((a,b)=>b[1]-a[1]).slice(0,10),activity};
}
function browse(data:CrmRecords,params:z.infer<typeof query>,timezone:string) {
  const start=(params.page-1)*25;
  const contacts=new Map(data.contacts.map(row=>[row.id,row]));
  const linkContact=(row:CrmRecords['opportunities'][number])=>({...row,contact:row.contactId?contacts.get(row.contactId)?.name??null:null});
  if(params.tab==='contacts') {
    const needle=params.q.toLowerCase();
    const list=data.contacts.filter(row=>(!params.filter||(row.source||'Unattributed')===params.filter)
      &&[row.name,row.email,row.phone,row.company].some(value=>value?.toLowerCase().includes(needle)))
      .sort((a,b)=>a.name.localeCompare(b.name)||a.id.localeCompare(b.id));
    return {records:list.slice(start,start+25).map(({fields,...row})=>row),total:list.length,
      sources:[...new Set(data.contacts.map(row=>row.source||'Unattributed'))].sort()};
  }
  if(params.tab==='pipeline') {
    const current=data.pipelines.find(item=>item.id===params.pipeline)??data.pipelines[0];
    const format=new Intl.DateTimeFormat('en-AU',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'});
    const opportunities=data.opportunities.filter(row=>(!current||row.pipelineId===current.id)&&(!params.owner||row.ownerId===params.owner)&&
      (!params.from&&!params.to||row.createdAt&&(!params.from||asDay(row.createdAt,format)>=params.from)&&(!params.to||asDay(row.createdAt,format)<=params.to)));
    const stages=current?.stages??[];
    const known=new Set(stages.map(stage=>stage.id));
    const others=opportunities.filter(row=>!known.has(row.stageId));
    const group=(id:string,name:string,list:typeof opportunities)=>({id,name,total:list.length,
      records:list.sort((a,b)=>(b.updatedAt??'').localeCompare(a.updatedAt??'')||a.id.localeCompare(b.id)).slice(start,start+25).map(linkContact)});
    return {pipeline:current?.id??null,pipelines:data.pipelines.map(({id,name})=>({id,name})),
      owners:[...new Set(data.opportunities.filter(row=>row.ownerId).map(row=>row.ownerId))].sort(),
      stages:[...stages.map(stage=>group(stage.id,stage.name,opportunities.filter(row=>row.stageId===stage.id))),
        ...(others.length?[group('unmapped','Unmapped stage',others)]:[])]};
  }
  return {metrics:crmMetrics(data,params.days,timezone)};
}

export function crmRoutes(app:FastifyInstance,tenant:Tenant,pool:Database,env:Config) {
  app.get(route,request=>{
    const {org}=orgParams.parse(request.params);
    const params=query.parse(request.query);
    return tenant(request,org,'write',async(db,_user,context)=>{
      const row=await readConnection(db,org);
      if(row&&!row.client_access&&!context.agency) return {status:'unavailable'};
      const data=row?.last_synced_at?await snapshot(db,org):undefined;
      return {...state(row),data:data?browse(data,params,context.organisation.timezone):null,currency:context.organisation.currency};
    });
  });
  app.get(route+'/contacts/:id',request=>{
    const {org,id}=orgParams.extend({id:recordId}).parse(request.params);
    return tenant(request,org,'write',async(db,_user,context)=>{
      const row=await readConnection(db,org);
      if(!row||!row.client_access&&!context.agency) throw missing();
      const data=await snapshot(db,org);
      const contact=data?.contacts.find(item=>item.id===id);
      if(!contact) throw missing();
      return {contact,opportunities:data?.opportunities.filter(item=>item.contactId===id).slice(0,100)};
    });
  });
  app.get(route+'/settings',request=>{
    const {org}=orgParams.parse(request.params);
    return tenant(request,org,'agency',async db=>{
      const row=await readConnection(db,org);
      return {configured:!!env.CRM_TOKEN_KEY,accounts:Object.keys(env.crmCredentials).sort(),...state(row),
        connection:row?{accountId:row.account_id,name:row.account_name,pipelines:row.pipelines,
          clientAccess:row.client_access,mapping:row.audit_mapping}:null};
    });
  });
  app.post(route+'/connect',limit,async request=>{
    const {org}=orgParams.parse(request.params);
    const {provider,accountId}=credentialParams.parse(request.body);
    const prior=await tenant(request,org,'agency',async db=>(await readConnection(db,org))?.revision??null);
    const cipher=tokenCipher(env,org,provider,accountId);
    const token=Object.hasOwn(env.crmCredentials,accountId)?env.crmCredentials[accountId]:null;
    if(!token) throw unavailable();
    const adapter=crmProviders[provider]();
    const account=await adapter.inspect({accountId,token});
    try {
      return await tenant(request,org,'agency',async(db,user)=>{
        await db.query('select id from quack.organisations where id=$1 for update',[org]);
        const existing=await readConnection(db,org,true);
        if((existing?.revision??null)!==prior) throw conflict();
        const same=existing?.provider===provider&&existing.account_id===accountId;
        if(existing&&!same) await db.query('delete from quack.crm_connections where org_id=$1',[org]);
        await db.query(`insert into quack.crm_connections(org_id,provider,account_id,account_name,encrypted_token,pipelines,capabilities)
          values($1,$2,$3,$4,$5,$6,$7) on conflict(org_id) do update set account_name=excluded.account_name,
          encrypted_token=excluded.encrypted_token,pipelines=excluded.pipelines,capabilities=excluded.capabilities,
          revision=gen_random_uuid(),sync_id=null,retry_after=null,error_code=null`,
          [org,provider,accountId,account.name,cipher.encrypt(token),JSON.stringify(account.pipelines),adapter.capabilities]);
        await audit(db,org,user.id,'CRM connection verified',org,{provider});
        return {name:account.name,pipelines:account.pipelines};
      });
    } catch(error) {
      if((error as {code?:string}).code==='23505') throw new HttpError(409,'crm_account_assigned','This CRM account is already assigned to a workspace.');
      throw error;
    }
  });
  app.put(route+'/settings',async request=>{
    const {org}=orgParams.parse(request.params);
    const body=z.strictObject({clientAccess:z.boolean(),mapping:mapping.nullable()}).parse(request.body);
    return tenant(request,org,'agency',async(db,user)=>{
      const row=await readConnection(db,org,true);
      if(!row) throw noConnection();
      if(body.mapping) validateAuditCrmMapping(row.pipelines,body.mapping);
      await db.query('update quack.crm_connections set client_access=$2,audit_mapping=$3 where org_id=$1',[org,body.clientAccess,body.mapping]);
      await audit(db,org,user.id,'CRM settings updated',org);
      return {ok:true};
    });
  });
  app.delete(route+'/settings',request=>{
    const {org}=orgParams.parse(request.params);
    return tenant(request,org,'agency',async(db,user)=>{
      await db.query('select id from quack.organisations where id=$1 for update',[org]);
      await db.query('delete from quack.crm_connections where org_id=$1',[org]);
      await audit(db,org,user.id,'CRM disconnected',org);
      return {ok:true};
    });
  });
  app.post(route+'/sync',limit,async request=>{
    const {org}=orgParams.parse(request.params);
    const run=randomUUID();
    const active=await tenant(request,org,'agency',async db=>{
      const row=await readConnection(db,org,true);
      if(!row) throw noConnection();
      if(row.retry_after&&row.retry_after.getTime()>Date.now()) throw new HttpError(429,'crm_retry_later','Wait until the CRM retry time.');
      if(row.sync_id&&Date.now()-Number(row.last_attempt_at)<240_000) throw new HttpError(409,'crm_sync_running','A CRM sync is already in progress.');
      const active=await crmAccount(db,env,org);
      await db.query('update quack.crm_connections set sync_id=$2,last_attempt_at=now() where org_id=$1',[org,run]);
      return active;
    });
    function complete(records?:CrmRecords,failure?:CrmFailure) {
      return transaction(pool,async db=>{
        await scope(db,'org_id',org);
        const result=await db.query(`update quack.crm_connections set sync_id=null,error_code=$3,
          retry_after=case when $4::int>0 then now()+$4::int*interval '1 second' end,
          last_synced_at=case when $3::text is null then now() else last_synced_at end,
          pipelines=coalesce($5::jsonb,pipelines)
          where org_id=$1 and sync_id=$2 and exists(select 1 from quack.organisations where id=$1)`,
          [org,run,failure?.code??null,failure?.retrySeconds??0,records?JSON.stringify(records.pipelines):null]);
        if(!result.rowCount) throw conflict();
        if(records) await db.query(`insert into quack.crm_snapshots(org_id,records) values($1,$2)
          on conflict(org_id) do update set records=excluded.records`,[org,records]);
      });
    }
    let records;
    try { records=await active.provider.records(active.credential); }
    catch(error) {
      const failure=error instanceof CrmFailure?error:new CrmFailure('crm_sync_failed','CRM sync failed. The last snapshot is retained.');
      await complete(undefined,failure);
      throw failure;
    }
    await complete(records);
    return {ok:true};
  });
}
