import { z } from 'zod';
import { HttpError } from './core.js';

export const recordId=z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
export type CrmContact={id:string;name:string;email:string|null;phone:string|null;company:string|null;source:string|null;
  createdAt:string|null;updatedAt:string|null;fields:{id:string;value:string}[];url:string|null};
export type CrmCompany={name:string;contactIds:string[]};
export type CrmOpportunity={id:string;name:string;contactId:string|null;pipelineId:string;stageId:string;
  ownerId:string|null;status:'open'|'won'|'lost'|'abandoned'|'unknown';value:number|null;createdAt:string|null;updatedAt:string|null;url:string|null};
export type CrmStage={id:string;name:string;position:number};
export type CrmPipeline={id:string;name:string;stages:CrmStage[]};
export type CrmTask={id:string;title:string;contactId:string;dueAt:string|null;completed:boolean};
export type CrmActivity={id:string;kind:'contact'|'opportunity';label:string;at:string};
export type CrmCapabilities={contacts:boolean;companies:boolean;opportunities:boolean;owners:boolean;tasks:boolean;collectedRevenue:boolean};
export type CrmRecords={contacts:CrmContact[];opportunities:CrmOpportunity[];pipelines:CrmPipeline[]};
export type Credential={accountId:string;token:string};
type TestContact={email:string;phone:string};
type AuditRecordCheck=TestContact&{contactId:string;opportunityId:string;pipelineId:string;requestedStageId:string;businessName?:string;website:string};
export type CrmProvider={
  capabilities:CrmCapabilities;
  inspect(credential:Credential):Promise<{name:string;pipelines:CrmPipeline[]}>;
  inspectAudit(credential:Credential):Promise<{name:string;pipelines:CrmPipeline[]}>;
  inspectAuditRecords(credential:Credential,input:AuditRecordCheck):Promise<Record<string,unknown>>;
  inspectAuditCandidate(credential:Credential,input:TestContact&{pipelineId:string}):Promise<Record<string,unknown>>;
  inspectAutomation(credential:Credential):Promise<{publishedWorkflows:number|null;publishedManagedAgents:number|null}>;
  records(credential:Credential):Promise<CrmRecords>;
  auditLead?(credential:Credential,input:{name:string;email:string;businessName?:string;phone?:string;website:string;
    pipelineId:string;stageId:string;testContact?:TestContact}):
    Promise<{contactId:string;opportunityId:string}>;
  move?(credential:Credential,input:{opportunityId:string;contactId:string;pipelineId:string;fromStageIds:string[];stageId:string;
    testContact?:TestContact}):Promise<void>;
};
export class CrmFailure extends HttpError {
  constructor(code:string,message:string,status=502,public retrySeconds=0,
    public upstream?:{status:number;operation:string}) {
    super(status,code,message);
  }
}
const responseInvalid=()=>new CrmFailure('crm_response_invalid','The CRM returned unexpected data. The last successful snapshot is retained.');
const denied=()=>new CrmFailure('crm_access_denied','The CRM rejected the token, location or required permissions.',422);
const schemaId=z.object({id:recordId});
const str=z.string().max(4000).nullish();
const contactSchema=schemaId.extend({locationId:recordId.optional(),firstName:str,lastName:str,name:str,contactName:str,
  companyName:str,source:str,email:str,phone:str,website:str,dateAdded:str,dateUpdated:str,customFields:z.array(z.unknown()).nullish()});
const opportunitySchema=schemaId.extend({locationId:recordId.optional(),name:str,contactId:recordId.nullish(),pipelineId:recordId,
  pipelineStageId:recordId,assignedTo:recordId.nullish(),status:str,monetaryValue:z.number().finite().nullish(),createdAt:str,updatedAt:str});
const pipelinesSchema=z.object({pipelines:z.array(schemaId.extend({name:z.string(),locationId:recordId.optional(),
  stages:z.array(schemaId.extend({name:z.string(),position:z.number().optional()}))}))});
const locationSchema=z.object({location:schemaId.extend({name:z.string().min(1),settings:z.object({
  allowDuplicateContact:z.boolean().optional(),allowDuplicateOpportunity:z.boolean().optional()
}).optional()})});
function checkDuplicates(location:z.infer<typeof locationSchema>['location']) {
  if(location.settings?.allowDuplicateContact!==false||location.settings.allowDuplicateOpportunity!==false) {
    throw new CrmFailure('crm_duplicate_settings','Disable duplicate contacts and opportunities for the authorised audit location before processing requests.',409);
  }
}
export function highLevelPhone(value:string) {
  const phone=value.replace(/[ ().-]/g,'');
  return /^0[23478]\d{8}$/.test(phone)?'+61'+phone.slice(1):phone;
}
function checkTestContact(contact:z.infer<typeof contactSchema>,target:TestContact) {
  if(contact.email?.toLowerCase()!==target.email||!contact.phone||highLevelPhone(contact.phone)!==highLevelPhone(target.phone)) {
    throw new CrmFailure('crm_test_contact_mismatch','The HighLevel contact does not match the approved test email and phone.',409);
  }
}
const timestamp=(date:string|null|undefined)=>date&&Number.isFinite(Date.parse(date))?new Date(date).toISOString():null;
const fields=z.object({id:recordId,value:z.unknown().optional(),fieldValue:z.unknown().optional()});
function customFields(values:unknown[]=[]):CrmContact['fields'] {
  return values.slice(0,60).flatMap(input=>{
    const parsed=fields.safeParse(input);
    if(!parsed.success) return [];
    const value=parsed.data.fieldValue??parsed.data.value;
    return ['string','number','boolean'].includes(typeof value)?[{id:parsed.data.id,value:String(value).slice(0,500)}]:[];
  });
}
const recordStatuses=z.enum(['open','won','lost','abandoned']);
const fixedOrigin='https://services.leadconnectorhq.com';
const appOrigin='https://app.gohighlevel.com';
const pageSize=100;
const maxPages=40;

export function highLevel(fetcher:typeof fetch=fetch):CrmProvider {
  async function call<T>(credential:Credential,path:string,schema:z.ZodType<T>,body?:object,method=body?'POST':'GET'):Promise<T> {
    let response:Response;
    try {
      response=await fetcher(fixedOrigin+path,{method,redirect:'manual',signal:AbortSignal.timeout(4500),
        headers:{Authorization:'Bearer '+credential.token,Version:'v3',Accept:'application/json',
          ...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
    } catch { throw new CrmFailure('crm_unreachable','The CRM could not be reached. Try synchronising again.'); }
    const operation=method+' '+path.split('?')[0].replace(/^(\/(?:locations|contacts|opportunities)\/)(?!search$|pipelines$)[\w-]+$/, '$1:id');
    const upstream={status:response.status,operation};
    if(response.status===401||response.status===403||response.status===404) {
      throw new CrmFailure('crm_access_denied','The CRM rejected the token, location or required permissions.',422,0,upstream);
    }
    if(response.status===429) {
      const retry=Number(response.headers.get('Retry-After'));
      throw new CrmFailure('crm_rate_limited','The CRM is rate limited. Try again after the retry time.',429,
        Number.isFinite(retry)&&retry>0?Math.min(3600,Math.ceil(retry)):60);
    }
    if(!response.ok) throw new CrmFailure('crm_request_failed','The CRM could not complete the request.',502,0,upstream);
    const result=schema.safeParse(await response.json().catch(()=>null));
    if(!result.success) throw responseInvalid();
    return result.data;
  }
  async function auditContacts(credential:Credential,email:string) {
    const matches=await call(credential,'/contacts/search',z.object({contacts:z.array(contactSchema)}),
      {locationId:credential.accountId,page:1,pageLimit:20,filters:[{field:'email',operator:'eq',value:email}]});
    if(matches.contacts.some(row=>row.locationId&&row.locationId!==credential.accountId)) throw responseInvalid();
    const exact=matches.contacts.filter(row=>row.email?.toLowerCase()===email);
    if(exact.length>1) throw new CrmFailure('crm_duplicate_contact','More than one contact matches the audit email. Resolve duplicates in the CRM.',409);
    return exact[0];
  }
  async function auditOpportunities(credential:Credential,contactId:string,pipelineId:string) {
    const matches=await call(credential,'/opportunities/search',z.object({opportunities:z.array(opportunitySchema)}),
      {locationId:credential.accountId,page:1,limit:20,
        filters:[{field:'contact_id',operator:'eq',value:contactId},{field:'pipeline_id',operator:'eq',value:pipelineId}]});
    if(matches.opportunities.some(row=>row.contactId!==contactId||row.pipelineId!==pipelineId||
      row.locationId&&row.locationId!==credential.accountId)) throw responseInvalid();
    if(matches.opportunities.length>1) throw new CrmFailure('crm_duplicate_opportunity','More than one opportunity matches this contact and pipeline.',409);
    return matches.opportunities[0];
  }
  async function collect<T extends {id:string;locationId?:string}>(credential:Credential,kind:'contacts'|'opportunities',item:z.ZodType<T>) {
    const schema=z.object({contacts:z.array(item).optional(),opportunities:z.array(item).optional(),total:z.number().int().min(0).optional()});
    const records=new Map<string,T>();
    for(let page=1;page<=maxPages;page++){
      const result=await call(credential,'/'+kind+'/search',schema,{locationId:credential.accountId,page,
        ...(kind==='contacts'?{pageLimit:pageSize}:{limit:pageSize})});
      const batch=result[kind];
      if(!batch||batch.some(row=>row.locationId&&row.locationId!==credential.accountId)) throw responseInvalid();
      const previous=records.size;
      for(const row of batch) records.set(row.id,row);
      if(result.total!==undefined&&records.size>=result.total) return [...records.values()];
      if(batch.length<pageSize) {
        if(result.total!==undefined) throw new CrmFailure('crm_incomplete','The CRM returned an incomplete result. Retry to keep totals accurate.');
        return [...records.values()];
      }
      if(records.size===previous) throw responseInvalid();
    }
    throw new CrmFailure('crm_snapshot_limit','This workspace exceeds the current safe CRM snapshot limit. The last complete result was retained.');
  }
  async function inspect(credential:Credential,forAudit=false) {
    const [account,listing]=await Promise.all([
      call(credential,'/locations/'+credential.accountId,locationSchema),
      call(credential,'/opportunities/pipelines?'+new URLSearchParams({locationId:credential.accountId}),pipelinesSchema)
    ]);
    if(account.location.id!==credential.accountId||listing.pipelines.some(p=>p.locationId&&p.locationId!==credential.accountId)) throw denied();
    if(forAudit) checkDuplicates(account.location);
    const pipelines=listing.pipelines.map(p=>({id:p.id,name:p.name,stages:p.stages.map((s,index)=>({id:s.id,name:s.name,
      position:s.position??index})).sort((a,b)=>a.position-b.position)}));
    return {name:account.location.name,pipelines};
  }
  function contact(row:z.infer<typeof contactSchema>,accountId:string):CrmContact {
    return {id:row.id,name:[row.firstName,row.lastName].filter(Boolean).join(' ')||row.name||row.contactName||row.email||'Unnamed contact',
      email:row.email??null,phone:row.phone??null,company:row.companyName??null,source:row.source?.slice(0,100)??null,
      createdAt:timestamp(row.dateAdded),updatedAt:timestamp(row.dateUpdated),
      fields:customFields(row.customFields??[]),url:appOrigin+'/v2/location/'+accountId+'/contacts/detail/'+row.id};
  }
  function opportunity(row:z.infer<typeof opportunitySchema>):CrmOpportunity {
    const status=recordStatuses.safeParse(row.status);
    return {id:row.id,name:row.name||'Unnamed opportunity',contactId:row.contactId??null,pipelineId:row.pipelineId,
      stageId:row.pipelineStageId,ownerId:row.assignedTo??null,status:status.success?status.data:'unknown',
      value:row.monetaryValue??null,createdAt:timestamp(row.createdAt),updatedAt:timestamp(row.updatedAt),url:null};
  }
  return {
    capabilities:{contacts:true,companies:false,opportunities:true,owners:true,tasks:false,collectedRevenue:false},
    inspect,
    inspectAudit:credential=>inspect(credential,true),
    async inspectAutomation(credential) {
      const query=new URLSearchParams({locationId:credential.accountId});
      const published=(error:unknown)=> {
        if(error instanceof CrmFailure) return null;
        throw error;
      };
      const [workflows,agents]=await Promise.all([
        call(credential,'/workflows/?'+query,z.object({workflows:z.array(z.object({status:z.enum(['draft','published'])}))}))
          .then(result=>result.workflows.filter(row=>row.status==='published').length).catch(published),
        call(credential,'/agent-studio/managed-agents?'+query+'&limit=1',z.object({total:z.number().int().nonnegative()}))
          .then(result=>result.total).catch(published)
      ]);
      return {publishedWorkflows:workflows,publishedManagedAgents:agents};
    },
    async inspectAuditRecords(credential,input) {
      const [{contact},{opportunity}]=await Promise.all([
        call(credential,'/contacts/'+input.contactId,z.object({contact:contactSchema})),
        call(credential,'/opportunities/'+input.opportunityId,z.object({opportunity:opportunitySchema}))
      ]);
      if(contact.id!==input.contactId||contact.locationId!==credential.accountId||opportunity.id!==input.opportunityId||
        opportunity.locationId!==credential.accountId||opportunity.contactId!==contact.id||opportunity.pipelineId!==input.pipelineId) throw responseInvalid();
      checkTestContact(contact,input);
      const website=(value:string)=>value.replace(/\/$/,'');
      return {contactId:contact.id,opportunityId:opportunity.id,stageId:opportunity.pipelineStageId,
        requestedStage:opportunity.pipelineStageId===input.requestedStageId,
        phoneMatches:true,emailMatches:true,businessNameMatches:contact.companyName===input.businessName,
        websiteMatches:Boolean(contact.website&&website(contact.website)===website(input.website)),
        opportunityBusinessNameMatches:Boolean(input.businessName&&opportunity.name==='Website audit · '+input.businessName)};
    },
    async inspectAuditCandidate(credential,input) {
      const contact=await auditContacts(credential,input.email);
      if(!contact) return {existingContactId:null,existingOpportunityId:null};
      checkTestContact(contact,input);
      const opportunity=await auditOpportunities(credential,contact.id,input.pipelineId);
      return {existingContactId:contact.id,existingOpportunityId:opportunity?.id??null};
    },
    async records(credential) {
      const [account,contacts,opportunities]=await Promise.all([inspect(credential),
        collect(credential,'contacts',contactSchema),collect(credential,'opportunities',opportunitySchema)]);
      return {pipelines:account.pipelines,contacts:contacts.map(row=>contact(row,credential.accountId)),opportunities:opportunities.map(opportunity)};
    },
    async auditLead(credential,input) {
      const {location}=await call(credential,'/locations/'+credential.accountId,locationSchema);
      if(location.id!==credential.accountId) throw denied();
      checkDuplicates(location);
      let contactId=(await auditContacts(credential,input.email))?.id;
      if(contactId&&input.testContact) {
        const {contact}=await call(credential,'/contacts/'+contactId,z.object({contact:contactSchema}));
        if(contact.id!==contactId||contact.locationId!==credential.accountId) throw responseInvalid();
        checkTestContact(contact,input.testContact);
      }
      if(!contactId) {
        // Upsert can match a different email by phone. Create leaves that record untouched on a conflict.
        const {contact:created}=await call(credential,'/contacts/',z.object({contact:contactSchema}),
          {locationId:credential.accountId,email:input.email,name:input.name,companyName:input.businessName,
            phone:input.phone?highLevelPhone(input.phone):undefined,website:input.website,source:'Website audit'});
        if(created.locationId!==credential.accountId||created.email?.toLowerCase()!==input.email) throw responseInvalid();
        if(input.testContact) checkTestContact(created,input.testContact);
        contactId=created.id;
      }
      // Create respects HighLevel's location-level duplicate guard and cannot reset a matched deal's stage.
      let opportunityId=(await auditOpportunities(credential,contactId,input.pipelineId))?.id;
      if(!opportunityId) {
        const {opportunity:created}=await call(credential,'/opportunities/',z.object({opportunity:schemaId}),
          {locationId:credential.accountId,contactId,pipelineId:input.pipelineId,pipelineStageId:input.stageId,
            name:'Website audit · '+(input.businessName||input.name),status:'open'});
        if(input.testContact) {
          const {opportunity}=await call(credential,'/opportunities/'+created.id,z.object({opportunity:opportunitySchema}));
          if(opportunity.id!==created.id||opportunity.locationId!==credential.accountId||opportunity.contactId!==contactId||
            opportunity.pipelineId!==input.pipelineId||opportunity.pipelineStageId!==input.stageId) throw responseInvalid();
        }
        opportunityId=created.id;
      }
      return {contactId,opportunityId};
    },
    async move(credential,{opportunityId,contactId,pipelineId,fromStageIds,stageId,testContact}) {
      if(testContact) {
        const {contact}=await call(credential,'/contacts/'+contactId,z.object({contact:contactSchema}));
        if(contact.id!==contactId||contact.locationId!==credential.accountId) throw responseInvalid();
        checkTestContact(contact,testContact);
      }
      const {opportunity}=await call(credential,'/opportunities/'+opportunityId,z.object({opportunity:opportunitySchema}));
      if(opportunity.id!==opportunityId||opportunity.locationId!==credential.accountId||
        opportunity.pipelineId!==pipelineId||opportunity.contactId!==contactId) throw responseInvalid();
      if(opportunity.pipelineStageId===stageId) return;
      if(!fromStageIds.includes(opportunity.pipelineStageId)||opportunity.status!=='open') {
        throw new CrmFailure('crm_stage_changed','The opportunity has progressed in the CRM. Review its stage before making changes.',409);
      }
      await call(credential,'/opportunities/'+opportunityId,z.object({opportunity:schemaId}),{pipelineId,pipelineStageId:stageId},'PUT');
      if(testContact) {
        const {opportunity:updated}=await call(credential,'/opportunities/'+opportunityId,z.object({opportunity:opportunitySchema}));
        if(updated.id!==opportunityId||updated.locationId!==credential.accountId||updated.contactId!==contactId||
          updated.pipelineId!==pipelineId||updated.pipelineStageId!==stageId) throw responseInvalid();
      }
    }
  };
}
export const crmProviders={highlevel:highLevel};
export type ProviderName=keyof typeof crmProviders;
