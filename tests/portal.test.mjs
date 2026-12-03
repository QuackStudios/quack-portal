import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createHash, createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../build/server/app.js';
import { supabaseIdentity } from '../build/server/auth.js';
import { config } from '../build/server/config.js';
import { siteSecret } from '../build/server/enquiries.js';
import { websiteSigningKey } from '../build/server/website-signing.js';
import { HttpError, scope, transaction } from '../build/server/core.js';
import { vault } from '../build/server/google.js';
import { runGoogleSchedule } from '../build/server/google-schedule.js';
import { join } from 'node:path';
import { googleClient } from '../build/server/google-provider.js';
import { openAIInterpreter } from '../build/server/insights.js';
import { chromium } from 'playwright';
import { indexScore, labValue, lighthouseScore } from '../src/audit-metrics.mjs';
import { criteria, referringDomains, scoreReport } from '../src/audit-model.mjs';
import { prospectAuditOrg, prospectAuditSite } from '../build/server/audit-scope.js';
import { isPublicAuditPath } from '../build/server/audit-origin.js';
import { recoverAuditMail } from '../build/server/audit-mail.js';
import { recoverAuditMakeWakes, runAuditCrm, wakeAuditMake } from '../build/server/audit-workflow.js';
import { auditEmailPreview, legacyAuditEmail } from '../build/server/audit-email-template.js';

const env=config({ NODE_ENV:'test',DATABASE_URL:'test',
  SUPABASE_URL:'http://127.0.0.1:54321',SUPABASE_ANON_KEY:'test',
  PORTAL_ORIGIN:'https://portal.example.test',INGESTION_MASTER_KEY:'7a'.repeat(32),
  GOOGLE_CLIENT_ID:'google-test',GOOGLE_CLIENT_SECRET:'google-test-secret',
  GOOGLE_AGENCY_CLIENT_ID:'agency-test',GOOGLE_AGENCY_CLIENT_SECRET:'agency-test-secret',GOOGLE_TOKEN_KEY:'9b'.repeat(32),
  GOOGLE_REALTIME_ENABLED:'true' });
const ids={
  agency:'10000000-0000-4000-8000-000000000001',
  alice:'10000000-0000-4000-8000-000000000002',
  bob:'10000000-0000-4000-8000-000000000003',
  viewer:'10000000-0000-4000-8000-000000000004',
  invited:'10000000-0000-4000-8000-000000000005',
  staff:'10000000-0000-4000-8000-000000000006',
  a:'20000000-0000-4000-8000-000000000001',
  b:'20000000-0000-4000-8000-000000000002',
  siteA:'30000000-0000-4000-8000-000000000001',
  siteB:'30000000-0000-4000-8000-000000000002',
  version:'30000000-0000-4000-8000-000000000003'
};
const session=user=>({ access_token:user,refresh_token:'refresh-'+user,expires_in:3600 });
function pgPool(pg) {
  let queue=Promise.resolve();
  return {
    async connect() {
      const ahead=queue;
      let release;
      queue=new Promise(resolve=>{ release=resolve; });
      await ahead;
      return {
        async query(sql,params) {
          const result=await pg.query(sql,params?.map(value=>value??null));
          return { rows:result.rows,rowCount:result.affectedRows||result.rows.length };
        },
        release
      };
    },
    async end() { await queue; await pg.close(); }
  };
}
async function fixture(t,{local=false,google,interpreter,identity,invitationEmail,auditKey,crm={}}={}) {
  const settings={...env,...(local?{PORTAL_ORIGIN:'http://127.0.0.1:4186',auditPublicOrigin:'http://127.0.0.1:4186',secure:false}:{}),
    ...(interpreter?{ai:{key:'mock-key',model:'mock-model',dailyLimit:1}}:{}),invitationEmail,AUDIT_INGEST_KEY:auditKey,...crm};
  const pg=new PGlite();
  await pg.exec('create schema auth; create table auth.users (id uuid primary key,email text unique not null)');
  for (const file of ['001_portal.sql','002_operations.sql','003_google.sql','004_ingestion_and_admin.sql','005_insight_interpretations.sql','006_agency_integrations.sql','007_enquiry_company.sql','008_reporting_quarantine.sql','009_protect_quarantined_assignments.sql','010_google_automation.sql','011_client_onboarding.sql','012_archive_workspaces.sql','013_invitation_delivery_diagnostics.sql','014_website_audits.sql','015_website_audit_shares.sql','016_prospect_audits.sql','017_workspace_crm.sql','018_audit_crm_workflow.sql','019_audit_journey.sql','020_audit_mail_staging_test.sql','021_audit_mail_quota.sql','022_audit_make_wake.sql','023_audit_editor_and_pro.sql','024_audit_desk_business_search.sql']) {
    await pg.exec(await readFile(new URL('../migrations/'+file,import.meta.url),'utf8'));
  }
  await pg.query('insert into auth.users(id,email) values($1,$2)',[ids.alice,'alice@example.test']);
  await pg.query("insert into quack.organisations(id,name,kind,required) values ($1,'Organisation A','trade','suburb'),($2,'Organisation B','trade','suburb')",[ids.a,ids.b]);
  await pg.query("insert into quack.websites(id,org_id,domain,secret_version) values ($1,$2,'a.example',$5),($3,$4,'b.example',$5)",[ids.siteA,ids.a,ids.siteB,ids.b,ids.version]);
  await pg.query("insert into quack.agency_roles(user_id,role) values ($1,'agency_admin'),($2,'agency_staff')",[ids.agency,ids.staff]);
  await pg.query("insert into quack.memberships(org_id,user_id,role) values ($1,$2,'owner'),($3,$4,'owner'),($1,$5,'viewer')",
    [ids.a,ids.alice,ids.b,ids.bob,ids.viewer]);
  const revoked=[];
  const provider={
    async user(token) { return Object.hasOwn(ids,token)?{ id:ids[token],email:token+'@example.test' }:null; },
    async signIn(email,password) { return password==='valid-password'?session(email.split('@')[0]):null; },
    async refresh(token) { return token==='refresh-alice'?session('alice'):null; },
    async revoke(token) { revoked.push(token); },
    async recover() {},
    async verify() { return null; },
    async password() {},
    ...identity
  };
  const app=await createApp(settings,pgPool(pg),provider,google,interpreter);
  t.after(()=>app.close());
  const call=(method,url,user,payload,headers={})=>app.inject({method,url,payload,headers:{
    origin:settings.PORTAL_ORIGIN,...(user?{cookie:(settings.secure?'__Host-':'')+'quack_access='+user}:{}),...headers
  }});
  const body={ formId:'contact',submissionId:'submission-1',name:'Test Enquiry',email:'person@example.test',
    message:'Please quote for a repair in the suburb of West End.',company:'Repair & Co',service:'Repairs',page:'https://example.test/contact?email=removed',
    utm:{source:'Referral'} };
  function ingest(site,data=body,{ signedAs=site,timestamp=String(Math.floor(Date.now()/1000)) }={}) {
    const payload=JSON.stringify(data);
    const secret=siteSecret(env.INGESTION_MASTER_KEY,signedAs,ids.version);
    const signature=createHmac('sha256',Buffer.from(secret,'hex')).update(timestamp+'.'+site+'.'+payload).digest('hex');
    return call('POST','/api/forms/'+site+'/submissions',null,payload,{
      'content-type':'application/json','x-quack-timestamp':timestamp,'x-quack-signature':signature
    });
  }
  return { app,pg,call,ingest,body,revoked };
}

test('session cookies, origin enforcement and restricted assets',async t=>{
  const {call,revoked}=await fixture(t);
  assert.equal((await call('GET','/readyz')).statusCode,200);
  assert.equal((await call('GET','/api/me')).statusCode,401);
  assert.equal((await call('GET','/demo.mjs')).statusCode,404);
  const runtime=await call('GET','/runtime.mjs');
  assert.match(runtime.body,/demoMode = false/);
  const signed=await call('POST','/api/auth/sign-in',null,{email:'alice@example.test',password:'valid-password'});
  assert.equal(signed.statusCode,204,signed.body);
  for (const cookie of signed.cookies) {
    assert.equal(cookie.httpOnly,true);
    assert.equal(cookie.secure,true);
    assert.equal(cookie.sameSite,'Strict');
  }
  assert.equal(signed.cookies.length,2);
  const account=await call('GET','/api/me','alice');
  assert.deepEqual(account.json().organisations.map(org=>org.id),[ids.a]);
  assert.equal((await call('PUT','/api/me/preferences','alice',{theme:'light'},{origin:'https://elsewhere.test'})).statusCode,403);
  assert.equal((await call('PUT','/api/me/preferences','alice',{theme:'light'})).statusCode,200);
  assert.equal((await call('GET','/api/me','alice')).json().theme,'light');
  assert.equal((await call('POST','/api/auth/refresh',null,undefined,{cookie:'__Host-quack_refresh=refresh-alice'})).statusCode,204);
  assert.equal((await call('POST','/api/auth/sign-out','alice')).statusCode,204);
  assert.deepEqual(revoked,['alice']);
});

const crmFixture={CRM_TOKEN_KEY:'15'.repeat(32),crmCredentials:{locA:'synthetic-token-A',locB:'synthetic-token-B',invalid:'synthetic-invalid'},
  AUDIT_REQUEST_KEY:'17'.repeat(32),AUDIT_MAKE_KEY:'18'.repeat(32),AUDIT_CRM_ORG_ID:ids.a};
const crmPipeline={id:'sales',name:'Audit pipeline',stages:[{id:'requested',name:'Requested',position:0},
  {id:'preparation',name:'Preparation',position:1},{id:'sent',name:'Sent',position:2},{id:'other',name:'Other',position:3}]};
const crmMapping={pipelineId:'sales',requestedStageId:'requested',sentStageId:'sent'};
function testCrmProvider(t) {
  const state={rateLimit:false,mismatch:false,creates:0,moves:0,pages:[],contact:null,opportunity:null,emails:[],failMail:false};
  const requests=[];
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    const url=new URL(input);
    if(url.origin==='https://api.resend.com') {
      const body=JSON.parse(init.body);
      const key=init.headers['Idempotency-Key'];
      state.emails.push({key,body,authorization:init.headers.Authorization});
      if(state.mailQuota) return Response.json({name:state.mailQuota},{status:429});
      return state.failMail?Response.json({name:'internal_server_error',message:'private provider details'}, {status:500}):
        Response.json({id:'fixture-'+key.replaceAll('/','-')});
    }
    assert.equal(url.origin,'https://services.leadconnectorhq.com');
    assert.equal(init.redirect,'manual');
    assert.equal(init.headers.Version,'v3');
    const token=init.headers.Authorization;
    if(token==='Bearer synthetic-invalid') return Response.json({message:'sensitive provider content'},{status:401});
    const loc=token.endsWith('-A')?'locA':'locB';
    const data=init.body?JSON.parse(init.body):{};
    requests.push({path:url.pathname,method:init.method});
    if(['/workflows/','/agent-studio/managed-agents'].includes(url.pathname)) return Response.json({}, {status:403});
    if(state.rateLimit&&url.pathname==='/contacts/search') return Response.json({}, {status:429,headers:{'Retry-After':'120'}});
    if(url.pathname==='/locations/'+loc) return Response.json({location:{id:loc,name:'Test '+loc,
      settings:{allowDuplicateContact:false,allowDuplicateOpportunity:state.allowDuplicates===true}}});
    if(url.pathname==='/opportunities/pipelines'&&url.searchParams.get('locationId')===loc) return Response.json({pipelines:[crmPipeline]});
    if(url.pathname==='/contacts/search') {
      assert.equal(data.locationId,loc);
      if(data.filters) return Response.json({contacts:state.contact?[state.contact]:[]});
      const now=new Date().toISOString();
      const indices=data.page===1?Array.from({length:100},(_,i)=>i):[99,100];
      state.pages.push(data.page);
      return Response.json({total:101,contacts:indices.map(i=>({id:'c'+i,locationId:state.mismatch?'other':loc,firstName:'Contact',
        lastName:String(i),email:'test'+i+'@example.invalid',companyName:'Test company',source:'Website',dateAdded:now,dateUpdated:now,
        customFields:[{id:'sourceCode',value:'synthetic'}]}))});
    }
    if(url.pathname==='/contacts/'&&init.method==='POST') {
      if(state.contact) return Response.json({}, {status:400});
      state.creates++;
      state.createdContactPayload=data;
      state.contactWriteToken=token;
      state.contact={id:'newContact',locationId:loc,email:data.email,phone:data.phone,companyName:data.companyName,website:data.website};
      if(state.loseContactResponse) throw new Error('Provider accepted the contact before the response was lost');
      return Response.json({contact:state.contact});
    }
    if(url.pathname==='/contacts/newContact'&&init.method==='GET') return Response.json({contact:state.contact});
    if(url.pathname==='/opportunities/search') {
      assert.equal(data.locationId,loc);
      const opportunity={id:'o1',name:'Test opportunity',contactId:'c0',pipelineId:'sales',pipelineStageId:'requested',
        status:'won',monetaryValue:400,assignedTo:'ownerA',createdAt:new Date().toISOString()};
      return Response.json(data.filters?{opportunities:state.opportunity?[state.opportunity]:[]}:{opportunities:[opportunity],total:1});
    }
    if(url.pathname==='/opportunities/'&&init.method==='POST') {
      if(state.opportunity) return Response.json({code:'OPPORTUNITY_NO_DUPLICATE'},{status:400});
      state.creates++;
      state.opportunity={id:'newOpportunity',locationId:loc,contactId:data.contactId,pipelineId:data.pipelineId,pipelineStageId:data.pipelineStageId,status:'open'};
      if(state.loseOpportunityResponse) throw new Error('Provider accepted the opportunity before the response was lost');
      return Response.json({opportunity:state.opportunity});
    }
    if(url.pathname==='/opportunities/newOpportunity'&&init.method==='GET') return Response.json({opportunity:state.opportunity});
    if(url.pathname==='/opportunities/newOpportunity'&&init.method==='PUT') {
      assert.deepEqual(data,{pipelineId:'sales',pipelineStageId:'sent'});
      state.moves++;
      state.opportunity.pipelineStageId=data.pipelineStageId;
      return Response.json({opportunity:state.opportunity});
    }
    assert.fail('Unexpected synthetic CRM request '+url.pathname);
  });
  return {state,requests};
}

test('workspace CRM protects private credentials and data, verifies locations, paginates and retains snapshots on errors',async t=>{
  const {state,requests}=testCrmProvider(t);
  const {call,pg}=await fixture(t,{crm:crmFixture});
  const a='/api/orgs/'+ids.a+'/crm', b='/api/orgs/'+ids.b+'/crm';
  const connect=(path,accountId,user='agency')=>call('POST',path+'/connect',user,{provider:'highlevel',accountId});
  assert.equal((await connect(a,'locA','alice')).statusCode,403);
  assert.equal((await connect(a,'locA','staff')).statusCode,403);
  assert.equal(requests.length,0);
  const invalid=await connect(a,'invalid');
  assert.equal(invalid.statusCode,422);
  assert.doesNotMatch(invalid.body,/sensitive provider content|synthetic-invalid/);
  assert.equal((await connect(a,'locA')).statusCode,200);
  assert.equal((await connect(b,'locA')).json().error.code,'crm_account_assigned');
  assert.equal((await connect(b,'locB')).statusCode,200);
  assert.equal((await call('GET',a+'/settings','alice')).statusCode,403);
  assert.doesNotMatch((await call('GET',a+'/settings','agency')).body,/synthetic-token/);
  const stored=(await pg.query('select encrypted_token from quack.crm_connections where org_id=$1',[ids.a])).rows[0];
  assert.doesNotMatch(stored.encrypted_token,/synthetic-token/);
  assert.equal((await call('GET',a,'alice')).json().status,'unavailable');
  assert.equal((await call('POST',a+'/sync','agency')).statusCode,200);
  assert.deepEqual(state.pages,[1,2]);
  assert.equal((await call('PUT',a+'/settings','agency',{clientAccess:true,mapping:{...crmMapping,sentStageId:'bogus'}})).statusCode,422);
  assert.equal((await call('PUT',a+'/settings','agency',{clientAccess:true,mapping:crmMapping})).statusCode,200);
  assert.equal((await call('GET',a,'viewer')).statusCode,403);
  assert.equal((await call('GET',a,'bob')).statusCode,403);
  assert.equal((await call('GET',b,'alice')).statusCode,403);
  const overview=(await call('GET',a,'alice')).json();
  assert.equal(overview.data.metrics.contacts,101);
  assert.equal(overview.data.metrics.wonValue,400);
  assert.equal(overview.capabilities.tasks,false);
  assert.equal(overview.capabilities.collectedRevenue,false);
  assert.equal((await call('GET',a+'?tab=contacts&page=2','alice')).json().data.records.length,25);
  assert.equal((await call('GET',a+'?tab=contacts&q=test100&filter=Website','alice')).json().data.total,1);
  assert.equal((await call('GET',a+'/contacts/c0','alice')).json().opportunities[0].id,'o1');
  assert.equal((await call('GET',a+'?tab=pipeline&owner=ownerA','alice')).json().data.stages[0].total,1);
  assert.equal((await call('GET',a+'/contacts/c0','bob')).statusCode,403);
  const scopeCheck=await transaction(pgPool(pg),db=>db.query('select 1 from quack.crm_snapshots'));
  assert.equal(scopeCheck.rows.length,0);
  state.rateLimit=true;
  assert.equal((await call('POST',a+'/sync','agency')).statusCode,429);
  assert.equal((await call('POST',a+'/sync','agency')).json().error.code,'crm_retry_later');
  const stale=(await call('GET',a,'alice')).json();
  assert.equal(stale.status,'error');
  assert.equal(stale.errorCode,'crm_rate_limited');
  assert.equal(stale.data.metrics.contacts,101);
  state.rateLimit=false;
  state.mismatch=true;
  await pg.query('update quack.crm_connections set retry_after=null where org_id=$1',[ids.a]);
  assert.equal((await call('POST',a+'/sync','agency')).json().error.code,'crm_response_invalid');
  assert.equal((await call('DELETE',a+'/settings','agency')).statusCode,200);
  assert.equal((await call('GET',a,'alice')).json().status,'disconnected');
  assert.equal((await pg.query('select org_id from quack.crm_snapshots where org_id=$1',[ids.a])).rows.length,0);
});

test('controlled production intake admits only the reserved request while public intake is closed',async t=>{
  const {state}=testCrmProvider(t);
  const crm={...crmFixture,auditProductionHost:true,auditIntakeEnabled:false,AUDIT_CONTROLLED_TEST_EMAIL:'tester@example.com',
    AUDIT_EMAIL_FROM:'sender@example.test',AUDIT_RESEND_API_KEY:'mock-audit'};
  const {call,pg}=await fixture(t,{crm});
  const make={authorization:'Bearer '+crm.AUDIT_MAKE_KEY};
  const intake={authorization:'Bearer '+crm.AUDIT_REQUEST_KEY};
  const body={id:'3568c76b-c6bc-49a9-9933-afcc3c8fbf03',firstName:'Test',lastName:'Operator',businessName:'Quack Studios',
    email:'tester@example.com',phone:'0400000010',websiteUrl:'https://quackstudios.com.au/',
    consent:{auditContact:true,privacyNoticeVersion:'v1'}};
  const submit=(candidate,headers=make)=>call('POST','/api/audit-workflow/controlled-request',null,candidate,headers);
  assert.equal((await call('POST','/api/audit-workflow/requests',null,body,intake)).statusCode,503);
  assert.equal((await submit(body,intake)).statusCode,403);
  assert.equal((await submit({...body,id:'40000000-0000-4000-8000-000000000077'})).statusCode,403);
  assert.equal((await submit({...body,email:'other@example.com'})).statusCode,403);
  assert.equal((await submit({...body,websiteUrl:'https://example.com/'})).statusCode,403);
  assert.equal((await submit({...body,consent:{...body.consent,marketing:true}})).statusCode,403);
  const landing=(input,headers=intake)=>call('POST','/api/audit-workflow/controlled-landing-request',null,input,headers);
  assert.equal((await landing(body,make)).statusCode,403);
  assert.equal((await landing({...body,email:'other@example.com'})).statusCode,403);
  assert.equal((await landing(body)).statusCode,201);
  assert.equal((await submit(body)).statusCode,200);
  assert.equal((await submit({...body,businessName:'Other Business'})).statusCode,409);
  assert.deepEqual((await pg.query('select id from quack.website_audit_requests')).rows,[{id:body.id}]);
  assert.equal(state.emails.length,1);
  assert.equal(state.emails[0].body.to,body.email);
  assert.equal((await call('POST','/api/audit-workflow/crm',null,{},make)).json().status,'disabled');
});

test('audit intake is idempotent and uses the workspace adapter only for explicitly isolated CRM writes',async t=>{
  const {state}=testCrmProvider(t);
  const crm={...crmFixture,CRM_TEST_WRITE_ORG:ids.a,CRM_TEST_WRITE_LOCATION:'locA',
    AUDIT_EMAIL_MODE:'live',AUDIT_EMAIL_FROM:'sender@example.test',AUDIT_RESEND_API_KEY:'mock-audit'};
  const {call,pg}=await fixture(t,{auditKey:'19'.repeat(32),crm});
  const requestHeader={authorization:'Bearer '+crmFixture.AUDIT_REQUEST_KEY};
  const makeHeader={authorization:'Bearer '+crmFixture.AUDIT_MAKE_KEY};
  const path='/api/audit-workflow/';
  const body={id:'40000000-0000-4000-8000-000000000077',firstName:'Synthetic',lastName:'Prospect',businessName:'Demo Business',
    email:'synthetic@example.invalid',phone:'0400000010',websiteUrl:'https://example.com/',message:'Improve lead generation',
    consent:{auditContact:true,privacyNoticeVersion:'v1'}};
  const machine=(endpoint,headers,body)=>call('POST',path+endpoint,null,body,headers);
  assert.equal((await machine('requests',makeHeader,body)).statusCode,403);
  assert.equal((await machine('requests',requestHeader,{...body,websiteUrl:'https://127.0.0.1/'})).statusCode,400);
  assert.equal((await machine('requests',requestHeader,body)).statusCode,201);
  assert.equal((await machine('requests',requestHeader,body)).statusCode,200);
  assert.equal((await machine('requests',requestHeader,{...body,businessName:'Different'})).statusCode,409);
  assert.equal((await machine('requests',requestHeader,{...body,id:'40000000-0000-4000-8000-000000000079'})).statusCode,409);
  assert.equal((await machine('requests',requestHeader,{...body,consent:{...body.consent,auditContact:false}})).statusCode,400);
  assert.equal(state.emails.length,1);
  assert.match(state.emails[0].body.html,/aria-label="We’ve received your audit request\."/);
  assert.doesNotMatch(state.emails[0].body.html,/<a /);
  assert.equal(state.emails[0].body.reply_to,undefined);
  assert.equal((await call('GET','/api/agency/audits','alice')).statusCode,403);
  assert.equal((await call('GET','/api/agency/audits?status=requested','agency')).json().audits[0].id,body.id);
  const claim=(await machine('claim',makeHeader)).json().request;
  assert.equal(claim.auditId,body.id);
  assert.equal(claim.businessName,body.businessName);
  assert.equal(claim.primaryGoal,body.message);
  assert.equal(claim.resultPath,'/api/orgs/'+prospectAuditOrg+'/audit-ingest/'+prospectAuditSite+'/'+body.id);
  assert.equal(claim.email,undefined);
  assert.equal((await machine('claim',makeHeader)).json().request,null);
  const review='/api/orgs/'+prospectAuditOrg+'/audit-review/'+body.id;
  assert.equal((await call('GET',review,'agency')).json().status,'generating');
  assert.equal((await call('GET',review,'alice')).statusCode,403);
  const base='/api/orgs/'+ids.a+'/crm';
  assert.equal((await call('POST',base+'/connect','agency',{provider:'highlevel',accountId:'locB'})).statusCode,200);
  assert.equal((await call('PUT',base+'/settings','agency',{clientAccess:true,mapping:crmMapping})).statusCode,200);
  assert.equal((await machine('crm',makeHeader)).json().errorCode,'crm_writes_disabled');
  assert.equal(state.creates,0);
  assert.equal((await call('POST',base+'/connect','agency',{provider:'highlevel',accountId:'locA'})).statusCode,200);
  assert.equal((await call('PUT',base+'/settings','agency',{clientAccess:true,mapping:crmMapping})).statusCode,200);
  const cool=()=>pg.query('update quack.website_audit_requests set crm_last_attempt_at=null');
  await cool();
  state.allowDuplicates=true;
  assert.equal((await machine('crm',makeHeader)).json().errorCode,'crm_duplicate_settings');
  assert.equal(state.creates,0);
  state.allowDuplicates=false;
  await cool();
  state.loseContactResponse=true;
  assert.equal((await machine('crm',makeHeader)).json().errorCode,'crm_unreachable');
  assert.equal(state.creates,1);
  state.loseContactResponse=false;
  await cool();
  state.loseOpportunityResponse=true;
  assert.equal((await machine('crm',makeHeader)).json().errorCode,'crm_unreachable');
  assert.equal(state.creates,2);
  assert.equal(state.emails.length,1);
  state.loseOpportunityResponse=false;
  await cool();
  assert.equal((await machine('crm',makeHeader)).json().status,'linked');
  assert.equal(state.creates,2);
  assert.deepEqual(state.createdContactPayload,{locationId:'locA',email:body.email,name:'Synthetic Prospect',
    companyName:body.businessName,phone:'+61400000010',website:body.websiteUrl,source:'Website audit'});
  const second={...body,id:'40000000-0000-4000-8000-000000000078',websiteUrl:'https://example.org/'};
  state.failMail=true;
  assert.equal((await machine('requests',requestHeader,second)).statusCode,201);
  assert.equal((await pg.query('select state from quack.website_audit_mail where audit_id=$1',[second.id])).rows[0].state,'failed');
  assert.equal((await machine('crm',makeHeader)).json().status,'linked');
  assert.equal(state.creates,2);
  const firstAckAttempt=state.emails.find(item=>item.key.includes(second.id));
  const legacyAcknowledgement={...legacyAuditEmail({email:second.email,name:second.firstName+' '+second.lastName,first_name:second.firstName,
    business_name:second.businessName},'acknowledgement',undefined,crm.AUDIT_EMAIL_BRAND_IMAGE_URL),
    to:firstAckAttempt.body.to,from:firstAckAttempt.body.from};
  const legacyAcknowledgementDigest=createHash('sha256').update(JSON.stringify(legacyAcknowledgement)).digest('hex');
  await pg.query("update quack.website_audit_mail set last_attempt_at=now()-interval '3 minutes',payload_digest=$2 where audit_id=$1",
    [second.id,legacyAcknowledgementDigest]);
  state.failMail=false;
  const recover=()=>recoverAuditMail(pgPool(pg),{...env,...crm});
  assert.equal((await recover()).state,'accepted');
  assert.equal((await recover()).state,'idle');
  const ackAttempts=state.emails.filter(item=>item.key.includes(second.id));
  assert.equal(ackAttempts.length,2);
  assert.equal(ackAttempts[0].key,ackAttempts[1].key);
  assert.deepEqual(ackAttempts[1].body,legacyAcknowledgement);
  assert.equal(ackAttempts[0].body.subject,'We received your website audit request');
  assert.match(ackAttempts[0].body.html,/audit-ready-paper\.jpg/);
  assert.match(ackAttempts[0].body.text,/private link when your interactive report is ready/);
  const receipt={auditId:body.id,revision:1,deliveryId:'fixture-audit-'+body.id+'-report-1'};
  assert.equal((await machine('delivered',requestHeader,receipt)).statusCode,403);
  assert.equal((await machine('delivered',makeHeader,receipt)).statusCode,409);
  await pg.query('insert into quack.website_audit_drafts(org_id,id,name,status,payload,delivery_hash) values($1,$2,$3,$4,$5,$6)',
    [prospectAuditOrg,body.id,'Synthetic','approved',{},'a'.repeat(64)]);
  await pg.query('insert into quack.website_audit_snapshots(org_id,id,revision,name,payload,approved_by) values($1,$2,1,$3,$4,$5)',
    [prospectAuditOrg,body.id,'Synthetic',{},ids.agency]);
  const email=review+'/request/email';
  assert.equal((await call('POST',email,'alice',{revision:1,confirmed:true})).statusCode,403);
  assert.equal((await call('POST',email,'agency',{revision:2,confirmed:true})).statusCode,409);
  assert.equal((await machine('delivered',makeHeader,receipt)).statusCode,409);
  state.failMail=true;
  assert.equal((await call('POST',email,'agency',{revision:1,confirmed:true})).json().state,'failed');
  assert.equal((await machine('delivered',makeHeader,receipt)).statusCode,409);
  await pg.query("update quack.website_audit_mail set last_attempt_at=now()-interval '2 minutes' where kind='report'");
  state.failMail=false;
  assert.equal((await call('POST',email,'agency',{revision:1,confirmed:true})).json().state,'accepted');
  const reportSends=state.emails.filter(item=>item.key.endsWith('/report/1'));
  assert.equal(reportSends.length,2);
  assert.deepEqual(reportSends[0],reportSends[1]);
  assert.match(reportSends[0].body.html,/audit-ready-paper\.jpg/);
  assert.match(reportSends[0].body.text,/View the interactive audit:/);
  assert.match(reportSends[0].body.text,/\/audit\/shared\/.*#[a-f0-9]{64}/);
  assert.match(reportSends[0].body.html,/href="https:\/\/[^"]+\/audit\/shared\/[^"]+#[a-f0-9]{64}"/);
  assert.equal((await call('GET','/api/agency/audits?status=sent','agency')).json().audits[0].id,body.id);
  assert.equal((await machine('delivered',makeHeader,receipt)).statusCode,200);
  assert.equal((await machine('delivered',makeHeader,receipt)).statusCode,200);
  assert.equal((await machine('delivered',makeHeader,{...receipt,revision:2})).statusCode,409);
  await cool();
  assert.equal((await machine('crm',makeHeader)).json().status,'updated');
  assert.equal(state.moves,1);
  assert.equal((await machine('crm',makeHeader)).json().status,'idle');
  assert.equal((await call('PUT',review+'/request/archive','staff',{archived:true})).statusCode,403);
  assert.equal((await call('PUT',review+'/request/archive','agency',{archived:true})).statusCode,200);
  assert.equal((await call('GET','/api/agency/audits?status=archived&q=Demo','agency')).json().audits[0].id,body.id);
});

const stagingMailSettings={...env,...crmFixture,NODE_ENV:'production',
  PORTAL_ORIGIN:'https://quack-portal-staging.andrew-94e.workers.dev',SUPABASE_URL:'https://database.example.com',
  AUDIT_EMAIL_MODE:'staging-test',AUDIT_EMAIL_TEST_ALLOWLIST:' Tester@example.com, other@example.org ',
  AUDIT_EMAIL_FROM:'audits@quackstudios.com.au',AUDIT_EMAIL_REPLY_TO:' replies@example.com ',
  AUDIT_RESEND_API_KEY:'mock-audit',RESEND_API_KEY:'mock-auth',SUPABASE_AUTH_ADMIN_KEY:'mock-admin',INVITATION_FROM:'invitations@example.com'};

test('staging audit email requires the staging origins and valid private settings',()=>{
  const settings=config(stagingMailSettings);
  assert.deepEqual([...settings.auditEmailTestAllowlist],['tester@example.com','other@example.org']);
  assert.deepEqual(settings.invitationEmail,{key:'mock-auth',from:'invitations@example.com'});
  for (const overrides of [{PORTAL_ORIGIN:'https://portal.example.com'},{AUDIT_PUBLIC_ORIGIN:'https://portal.example.com'},
    {NODE_ENV:'development'},{AUDIT_EMAIL_TEST_ALLOWLIST:''},{AUDIT_EMAIL_TEST_ALLOWLIST:'*@example.com'},
    {AUDIT_EMAIL_TEST_ALLOWLIST:'tester@example.com, invalid'},{AUDIT_EMAIL_FROM:undefined},{AUDIT_RESEND_API_KEY:undefined}]) {
    assert.throws(()=>config({...stagingMailSettings,...overrides}),/Staging audit mail/);
  }
  assert.throws(()=>config({...stagingMailSettings,AUDIT_EMAIL_REPLY_TO:'Name <replies@example.com>'}),/AUDIT_EMAIL_REPLY_TO/);
});

test('staging audit delivery sends only to exact allowlisted recipients and verifies provider acceptance',async t=>{
  const {state}=testCrmProvider(t);
  const settings=config(stagingMailSettings);
  let authAccountsCreated=0;
  const {call,pg}=await fixture(t,{crm:settings,identity:{
    async createInvitedUser() { authAccountsCreated++; throw new Error('Audit intake must not provision Auth accounts'); }
  }});
  const base='/api/audit-workflow/';
  const intake={authorization:'Bearer '+settings.AUDIT_REQUEST_KEY};
  const make={authorization:'Bearer '+settings.AUDIT_MAKE_KEY};
  const allowed={id:'40000000-0000-4000-8000-000000000081',firstName:'Staging',lastName:'Tester',businessName:'Staging Test',
    email:'TESTER@example.com',phone:'0400000010',websiteUrl:'https://example.com/',
    consent:{auditContact:true,privacyNoticeVersion:'v1'}};
  const blocked={...allowed,id:'40000000-0000-4000-8000-000000000082',email:'tester+alias@example.com'};
  const submit=body=>call('POST',base+'requests',null,body,intake);
  const portalAccess=async ()=>(await pg.query(`select
    (select count(*)::int from auth.users) as users,
    (select count(*)::int from quack.organisations) as workspaces,
    (select count(*)::int from quack.memberships) as memberships,
    (select count(*)::int from quack.invitations) as invitations`)).rows[0];
  const before=await portalAccess();
  const received=await submit(allowed);
  assert.equal(received.statusCode,201);
  assert.deepEqual(received.json(),{auditId:allowed.id,status:'queued'});
  assert.equal(received.cookies.length,0);
  assert.equal((await submit(allowed)).statusCode,200);
  assert.equal((await submit(blocked)).statusCode,201);
  assert.deepEqual(await portalAccess(),before);
  assert.equal(authAccountsCreated,0);
  assert.equal((await call('GET','/api/me')).statusCode,401);
  assert.deepEqual((await pg.query('select distinct org_id from quack.website_audit_requests')).rows,[{org_id:prospectAuditOrg}]);
  assert.equal((await call('POST',base+'acknowledge',null,{auditId:blocked.id},make)).json().state,'simulated');
  assert.equal(state.emails.length,1);
  assert.equal(state.emails[0].body.to,'tester@example.com');
  assert.equal(state.emails[0].authorization,'Bearer mock-audit');
  assert.equal(state.emails[0].body.from,'Quack Studios <audits@quackstudios.com.au>');
  assert.equal(state.emails[0].body.reply_to,'replies@example.com');
  assert.match(state.emails[0].body.html,/aria-label="We’ve received your audit request\."/);
  assert.equal((await call('POST',base+'crm',null,{},make)).json().status,'disabled');

  const approve=async id=>{
    await pg.query('insert into quack.website_audit_drafts(org_id,id,name,status,payload,delivery_hash) values($1,$2,$3,$4,$5,$6)',
      [prospectAuditOrg,id,'Staging Test','approved',{},'a'.repeat(64)]);
    await pg.query('insert into quack.website_audit_snapshots(org_id,id,revision,name,payload,approved_by) values($1,$2,1,$3,$4,$5)',
      [prospectAuditOrg,id,'Staging Test',{},ids.agency]);
    return '/api/orgs/'+prospectAuditOrg+'/audit-review/'+id+'/request/email';
  };
  const allowedPath=await approve(allowed.id);
  const blockedPath=await approve(blocked.id);
  const preview=async path=>(await call('GET',path,'agency')).json();
  const send=async path=>(await call('POST',path,'agency',{revision:1,confirmed:true})).json();
  assert.equal((await preview(blockedPath)).stagingRecipientAllowed,false);
  assert.equal((await send(blockedPath)).state,'simulated');
  assert.equal((await preview(blockedPath)).sentAt,null);
  assert.equal((await pg.query('select id from quack.website_audit_shares')).rows.length,0);
  assert.equal(state.emails.length,1);

  assert.equal((await preview(allowedPath)).stagingRecipientAllowed,true);
  state.failMail=true;
  assert.deepEqual(await send(allowedPath),{state:'failed',errorCode:'provider_rejected',providerId:null,
    providerStatus:500,providerErrorCode:'internal_server_error'});
  assert.equal((await preview(allowedPath)).sentAt,null);
  // Simulate an in-flight report whose original request used the pre-redesign HTML.
  const originalRecipient=(await pg.query('select name,email,first_name,business_name from quack.website_audit_requests where id=$1',
    [allowed.id])).rows[0];
  const attempted=state.emails[1].body;
  const link=attempted.html.match(/href="([^"]+)"/)[1];
  const priorEmail=legacyAuditEmail(originalRecipient,'report',link,settings.AUDIT_EMAIL_BRAND_IMAGE_URL);
  const priorBody={...priorEmail,to:attempted.to,from:attempted.from,reply_to:attempted.reply_to};
  const priorDigest=createHash('sha256').update(JSON.stringify(priorBody)).digest('hex');
  await pg.query("update quack.website_audit_mail set last_attempt_at=now()-interval '2 minutes',payload_digest=$1 where kind='report' and audit_id=$2",
    [priorDigest,allowed.id]);
  state.failMail=false;
  const receipt=await send(allowedPath);
  assert.equal(receipt.state,'accepted');
  assert.equal(receipt.providerStatus,200);
  assert.match(receipt.providerId,/^fixture-audit-/);
  assert.equal((await send(allowedPath)).state,'accepted');
  assert.equal(state.emails.length,3);
  assert.equal(state.emails[2].key,state.emails[1].key);
  assert.deepEqual(state.emails[2].body,priorBody);
  assert.equal(state.emails[2].authorization,'Bearer mock-audit');
  assert.equal(state.emails[2].body.from,'Quack Studios <audits@quackstudios.com.au>');
  assert.equal(state.emails[2].body.reply_to,'replies@example.com');
  assert.match(state.emails[2].body.html,/href="https:\/\/quack-portal-staging\.andrew-94e\.workers\.dev\/audit\/shared\/[^#]+#[a-f0-9]{64}"/);
  const [,shareId,shareToken]=state.emails[2].body.html.match(/\/audit\/shared\/([^#"]+)#([a-f0-9]{64})/);
  const sharePath='/api/audit-shares/'+shareId;
  assert.equal((await call('GET',sharePath,null)).statusCode,404);
  assert.equal((await call('POST',sharePath+'/session',null,undefined,{authorization:'Bearer '+shareToken})).statusCode,204);
  const {history,sentAt}=await preview(allowedPath);
  assert.equal((await preview(blockedPath)).history.find(row=>row.kind==='acknowledgement').errorCode,'recipient_not_allowlisted');
  assert.ok(sentAt);
  assert.deepEqual(history.map(row=>[row.kind,row.mode,row.state,row.providerId]),['report','acknowledgement'].map((kind,index)=>
    [kind,'staging-test','accepted','fixture-'+state.emails[index?0:2].key.replaceAll('/','-')]));
});

test('restricted CRM preflight and processing enforce the exact audit, identity and stages',async t=>{
  const target={auditRequestId:'40000000-0000-4000-8000-000000000085',email:'tester@example.com',phone:'0400000010',
    locationId:'locA',pipelineId:'sales',requestedStageId:'requested',preparationStageId:'preparation',sentStageId:'sent'};
  const settings={...stagingMailSettings,CRM_AUDIT_TEST_TARGET:JSON.stringify(target),CRM_AUDIT_HIGHLEVEL_TOKEN:'separate-audit-token-A',
    CRM_HIGHLEVEL_CREDENTIALS:JSON.stringify(crmFixture.crmCredentials),CRM_AUDIT_WRITE_MODE:'disabled'};
  const active=config({...settings,CRM_AUDIT_WRITE_MODE:'staging-test'});
  const disabled=config(settings);
  assert.throws(()=>config({...settings,PORTAL_ORIGIN:'https://portal.example.com'}),/staging origins/);
  assert.throws(()=>config({...settings,CRM_AUDIT_WRITE_MODE:'staging-test',CRM_AUDIT_TEST_TARGET:undefined}),/test target/);
  assert.throws(()=>config({...settings,CRM_AUDIT_HIGHLEVEL_TOKEN:crmFixture.crmCredentials.locA}),/separate private integration/);
  const {state}=testCrmProvider(t);
  const {call,pg}=await fixture(t,{crm:disabled});
  const intake={authorization:'Bearer '+disabled.AUDIT_REQUEST_KEY};
  const make={authorization:'Bearer '+disabled.AUDIT_MAKE_KEY};
  const machine='/api/audit-workflow/';
  const body={id:target.auditRequestId,firstName:'Staging',lastName:'Tester',businessName:'Staging Test',
    email:target.email,phone:target.phone,websiteUrl:'https://example.com/',consent:{auditContact:true,privacyNoticeVersion:'v1'}};
  assert.equal((await call('POST',machine+'requests',null,{...body,id:'40000000-0000-4000-8000-000000000084',
    websiteUrl:'https://example.org/'},intake)).statusCode,201);
  assert.equal((await call('POST',machine+'requests',null,body,intake)).statusCode,201);
  const connection='/api/orgs/'+ids.a+'/crm';
  assert.equal((await call('POST',connection+'/connect','agency',{provider:'highlevel',accountId:'locA'})).statusCode,200);
  const mapping=preparationStageId=>call('PUT',connection+'/settings','agency',{
    clientAccess:true,mapping:{...crmMapping,preparationStageId}});
  assert.equal((await mapping('sent')).statusCode,422);
  assert.equal((await mapping('other')).statusCode,200);
  assert.equal((await call('POST',machine+'crm-preflight',null,{},make)).json().error.code,'crm_test_mapping_mismatch');
  assert.equal((await mapping('preparation')).statusCode,200);
  assert.equal((await call('POST',machine+'crm-preflight',null,{})).statusCode,403);
  assert.deepEqual((await call('POST',machine+'crm-preflight',null,{},make)).json(),
    {status:'ready',auditId:target.auditRequestId,writeEnabled:false,reportRecipientAllowed:true,
      automation:{publishedWorkflows:null,publishedManagedAgents:null},records:null,
      candidate:{existingContactId:null,existingOpportunityId:null}});
  const pool=pgPool(pg);
  assert.equal((await runAuditCrm(pool,disabled)).status,'disabled');
  const differentPhone=config({...settings,CRM_AUDIT_WRITE_MODE:'staging-test',
    CRM_AUDIT_TEST_TARGET:JSON.stringify({...target,phone:'+61400000011'})});
  assert.equal((await runAuditCrm(pool,differentPhone)).status,'idle');
  assert.equal(state.creates,0);
  assert.equal((await runAuditCrm(pool,active)).status,'linked');
  assert.equal(state.creates,2);
  assert.equal(state.contactWriteToken,'Bearer separate-audit-token-A');
  assert.equal(state.opportunity.pipelineStageId,'requested');
  const {rows:linked}=await pg.query('select id,crm_contact_id,crm_opportunity_id from quack.website_audit_requests where crm_opportunity_id is not null');
  assert.deepEqual(linked,[{id:target.auditRequestId,crm_contact_id:'newContact',crm_opportunity_id:'newOpportunity'}]);
  const cool=()=>pg.query('update quack.website_audit_requests set crm_last_attempt_at=null');
  await cool();
  state.opportunity.pipelineStageId='preparation';
  assert.equal((await runAuditCrm(pool,active)).status,'idle');
  assert.equal(state.moves,0);
  await pg.query('insert into quack.website_audit_drafts(org_id,id,name,status,payload,delivery_hash) values($1,$2,$3,$4,$5,$6)',
    [prospectAuditOrg,target.auditRequestId,'Staging Test','approved',{},'a'.repeat(64)]);
  await pg.query('insert into quack.website_audit_snapshots(org_id,id,revision,name,payload,approved_by) values($1,$2,1,$3,$4,$5)',
    [prospectAuditOrg,target.auditRequestId,'Staging Test',{},ids.agency]);
  const email='/api/orgs/'+prospectAuditOrg+'/audit-review/'+target.auditRequestId+'/request/email';
  assert.equal((await call('POST',email,'agency',{revision:1,confirmed:true})).json().state,'accepted');
  state.contact.phone='+61400000012';
  assert.equal((await runAuditCrm(pool,active)).errorCode,'crm_test_contact_mismatch');
  assert.equal(state.moves,0);
  state.contact.phone=target.phone;
  await cool();
  state.opportunity.pipelineStageId='other';
  assert.equal((await runAuditCrm(pool,active)).errorCode,'crm_stage_changed');
  assert.equal(state.moves,0);
  await cool();
  state.opportunity.pipelineStageId='preparation';
  assert.equal((await runAuditCrm(pool,active)).status,'updated');
  assert.equal(state.opportunity.pipelineStageId,'sent');
  assert.equal((await runAuditCrm(pool,active)).status,'idle');
  assert.equal(state.creates,2);
  assert.equal(state.moves,1);
});

test('Make wake sends only the versioned request ID and keeps a failed wake recoverable',async t=>{
  const headers={authorization:'Bearer '+crmFixture.AUDIT_REQUEST_KEY};
  const make={authorization:'Bearer '+crmFixture.AUDIT_MAKE_KEY};
  const configured=config({...env,AUDIT_MAKE_WAKE_URL:'https://hook.eu2.make.com/example-hook',AUDIT_MAKE_WAKE_KEY:'mock-protected-wake-key'});
  const {call,pg}=await fixture(t,{crm:{...configured,...crmFixture},auditKey:'19'.repeat(32)});
  const path='/api/audit-workflow/';
  const id='40000000-0000-4000-8000-000000000100';
  const payload={id,firstName:'Wake',lastName:'Test',businessName:'Example',email:'wake@example.invalid',
    phone:'0400000010',websiteUrl:'https://quackstudios.com.au/',consent:{auditContact:true,privacyNoticeVersion:'v1'}};
  let wakes=0;
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(url,configured.AUDIT_MAKE_WAKE_URL);
    assert.equal(init.redirect,'manual');
    assert.equal(init.method,'POST');
    assert.deepEqual(init.headers,{'x-make-apikey':'mock-protected-wake-key','Content-Type':'application/json'});
    assert.deepEqual(JSON.parse(init.body),{version:1,event:'audit.requested',auditId:id});
    wakes++;
    return new Response(null,{status:wakes===1?503:204});
  });
  assert.equal((await call('POST',path+'requests',null,payload,headers)).statusCode,201);
  assert.equal((await call('POST',path+'requests',null,payload,headers)).statusCode,200);
  assert.equal(wakes,1);
  const review='/api/orgs/'+prospectAuditOrg+'/audit-review/'+id;
  assert.equal((await call('GET',review,'agency')).json().intake.makeWakeState,'failed');
  await pg.query("update quack.website_audit_requests set make_wake_at=now()-interval '31 seconds' where id=$1",[id]);
  assert.deepEqual((await call('POST',review+'/request/retry','agency')).json(),{status:'queued',wakeAccepted:true});
  assert.equal((await call('GET',review,'agency')).json().intake.makeWakeState,'accepted');
  const recoveryConfig={...configured,auditProductionHost:true,auditIntakeEnabled:true,AUDIT_EVIDENCE_MODE:'owned'};
  assert.equal((await recoverAuditMakeWakes(pgPool(pg),recoveryConfig)).status,'idle');
  const ageWake=()=>pg.query("update quack.website_audit_requests set make_wake_at=now()-interval '6 minutes' where id=$1",[id]);
  await ageWake();
  assert.equal((await recoverAuditMakeWakes(pgPool(pg),{...recoveryConfig,auditIntakeEnabled:false})).status,'disabled');
  assert.equal((await recoverAuditMakeWakes(pgPool(pg),recoveryConfig)).status,'wake_accepted');
  assert.equal(wakes,3);
  const result=await call('POST',path+'claim',null,{auditId:id},make);
  assert.equal(result.json().request.auditId,id);
  assert.equal((await call('POST',path+'claim',null,{auditId:id},make)).json().request,null);
  await ageWake();
  assert.equal((await recoverAuditMakeWakes(pgPool(pg),recoveryConfig)).status,'idle');
  assert.equal(wakes,3);
});

test('public production intake acknowledges pending evidence and dispatches only the owned site',async t=>{
  const settings=config({...stagingMailSettings,PORTAL_ORIGIN:'https://portal.quackstudios.com.au',
    AUDIT_EMAIL_MODE:'live',AUDIT_INTAKE_ENABLED:'true',AUDIT_EVIDENCE_MODE:'owned',AUDIT_INGEST_KEY:'19'.repeat(32),
    AUDIT_MAKE_WAKE_URL:'https://hook.eu2.make.com/example-hook',AUDIT_MAKE_WAKE_KEY:'mock-protected-wake-key'});
  const mails=[],wakes=[];
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    if(String(input)===settings.AUDIT_MAKE_WAKE_URL) {
      wakes.push(JSON.parse(init.body).auditId);
      return new Response(null,{status:204});
    }
    assert.equal(new URL(input).origin,'https://api.resend.com');
    mails.push(JSON.parse(init.body).to);
    return Response.json({id:'fixture-'+mails.length});
  });
  const {call,pg}=await fixture(t,{crm:settings});
  const path='/api/audit-workflow/';
  const body={id:'40000000-0000-4000-8000-000000000102',firstName:'Public',lastName:'Request',businessName:'Example',
    email:'audits@example.com',phone:'0400000020',websiteUrl:'https://example.com/',consent:{auditContact:true,privacyNoticeVersion:'v1'}};
  const submit=payload=>call('POST',path+'requests',null,payload,{authorization:'Bearer '+settings.AUDIT_REQUEST_KEY});
  const claim=payload=>call('POST',path+'claim',null,payload,{authorization:'Bearer '+settings.AUDIT_MAKE_KEY});
  assert.equal((await submit(body)).statusCode,201);
  assert.equal((await submit(body)).statusCode,200);
  assert.equal((await submit({...body,id:'40000000-0000-4000-8000-000000000103'})).statusCode,409);
  assert.equal(mails.length,1);
  const review='/api/orgs/'+prospectAuditOrg+'/audit-review/'+body.id;
  assert.equal((await call('GET','/api/agency/audits','agency')).json().audits[0].status,'pending_evidence');
  const details=(await call('GET',review,'agency')).json();
  assert.equal(details.status,'pending_evidence');
  assert.equal(details.intake.acknowledgement.state,'accepted');
  assert.equal((await call('POST',review+'/request/retry','agency')).statusCode,409);
  assert.equal((await claim({})).json().request,null);
  assert.equal((await claim({auditId:body.id})).json().request,null);
  assert.equal((await recoverAuditMakeWakes(pgPool(pg),settings)).status,'idle');
  assert.deepEqual(wakes,[]);
  const owned={...body,id:'40000000-0000-4000-8000-000000000104',websiteUrl:'https://quackstudios.com.au/'};
  assert.equal((await submit(owned)).statusCode,201);
  assert.deepEqual(wakes,[owned.id]);
  assert.equal((await claim({})).json().request.auditId,owned.id);
  assert.equal(await wakeAuditMake(pgPool(pg),{...settings,AUDIT_EVIDENCE_MODE:'paused'},body.id),true);
  assert.deepEqual(wakes,[owned.id]);
});

test('production CRM preflight verifies the dedicated credential and pinned pipeline with writes disabled',async t=>{
  const settings={...stagingMailSettings,PORTAL_ORIGIN:'https://portal.example.com',AUDIT_EMAIL_MODE:'disabled',
    CRM_AUDIT_WRITE_LOCATION:'locA',CRM_AUDIT_WRITE_PIPELINE:'sales',CRM_AUDIT_HIGHLEVEL_TOKEN:'separate-audit-token-A',
    CRM_HIGHLEVEL_CREDENTIALS:JSON.stringify(crmFixture.crmCredentials)};
  const {state}=testCrmProvider(t);
  const ingestKey='19'.repeat(32);
  const inactive=config({...settings,PORTAL_ORIGIN:'https://portal.quackstudios.com.au',AUDIT_INGEST_KEY:ingestKey,
    AUDIT_CONTROLLED_TEST_EMAIL:'claim@example.invalid',AUDIT_MAKE_WAKE_URL:'https://hook.eu2.make.com/example-hook',
    AUDIT_MAKE_WAKE_KEY:'mock-protected-wake-key'});
  assert.throws(()=>config({...settings,CRM_AUDIT_WRITE_MODE:'live',CRM_AUDIT_WRITE_PIPELINE:undefined}),/pipeline/);
  const {call,pg}=await fixture(t,{crm:{...inactive,AUDIT_INGEST_KEY:ingestKey}});
  const closed=await call('POST','/api/audit-workflow/requests',null,{},
    {authorization:'Bearer '+inactive.AUDIT_REQUEST_KEY});
  assert.equal(closed.statusCode,503);
  assert.equal(closed.json().error.code,'audit_intake_closed');
  assert.throws(()=>config({...settings,AUDIT_INTAKE_ENABLED:'true'}),/Opening production audit intake/);
  const id='3568c76b-c6bc-49a9-9933-afcc3c8fbf03';
  await pg.query('insert into quack.website_audit_requests(id,name,email,website_url,body_hash) values($1,$2,$3,$4,$5)',
    [id,'Claimed audit','claim@example.invalid','https://quackstudios.com.au/','7'.repeat(64)]);
  const ingestion='/api/orgs/'+prospectAuditOrg+'/audit-ingest/'+prospectAuditSite+'/'+id;
  const failure={status:'failed',failure_stage:'validation'};
  const deliver=()=>call('POST',ingestion,null,failure,{authorization:'Bearer '+ingestKey});
  const beforeClaim=await deliver();
  assert.equal(beforeClaim.statusCode,409);
  assert.equal(beforeClaim.json().error.code,'audit_claim_required');
  const claimed=await call('POST','/api/audit-workflow/claim',null,{auditId:id},{authorization:'Bearer '+inactive.AUDIT_MAKE_KEY});
  assert.equal(claimed.json().request.auditId,id);
  assert.equal((await deliver()).statusCode,201);
  assert.equal((await deliver()).statusCode,200);
  const claimId=claimed.json().request.claimId;
  const scoped=id=>call('POST',ingestion,null,failure,{authorization:'Bearer '+ingestKey,'x-audit-claim-id':id});
  assert.equal((await scoped(claimId)).statusCode,201);
  assert.equal((await scoped(claimId)).json().replayed,true);
  const next=await call('POST','/api/audit-workflow/claim',null,{auditId:id},{authorization:'Bearer '+inactive.AUDIT_MAKE_KEY});
  const nextClaimId=next.json().request.claimId;
  assert.notEqual(nextClaimId,claimId);
  assert.equal((await scoped(nextClaimId)).statusCode,201);
  const stale=await scoped(claimId);
  assert.equal(stale.statusCode,409);
  assert.equal(stale.json().error.code,'audit_claim_stale');
  const path='/api/orgs/'+ids.a+'/crm';
  assert.equal((await call('POST',path+'/connect','agency',{provider:'highlevel',accountId:'locA'})).statusCode,200);
  assert.equal((await call('PUT',path+'/settings','agency',{clientAccess:true,mapping:crmMapping})).statusCode,200);
  const {status,writeEnabled,emailMode}= (await call('POST','/api/audit-workflow/crm-preflight',null,{},
    {authorization:'Bearer '+inactive.AUDIT_MAKE_KEY})).json();
  assert.deepEqual({status,writeEnabled,emailMode},{status:'ready',writeEnabled:false,emailMode:'disabled'});
  assert.equal((await runAuditCrm(pgPool(pg),inactive)).status,'disabled');
  assert.equal(state.creates,0);
});

test('Resend quotas persist acknowledgement and approved report jobs until a safe retry',async t=>{
  const {state}=testCrmProvider(t);
  const settings=config(stagingMailSettings);
  const {call,pg}=await fixture(t,{crm:settings});
  const id='40000000-0000-4000-8000-000000000086';
  const consent={auditContact:true,privacyNoticeVersion:'v1'};
  state.mailQuota='monthly_quota_exceeded';
  assert.equal((await call('POST','/api/audit-workflow/requests',null,{id,firstName:'Quota',lastName:'Test',businessName:'Test',
    email:'tester@example.com',phone:'0400000010',websiteUrl:'https://example.com/',consent},
    {authorization:'Bearer '+settings.AUDIT_REQUEST_KEY})).statusCode,201);
  assert.equal(state.emails.length,1);
  await pg.query('insert into quack.website_audit_drafts(org_id,id,name,status,payload,delivery_hash) values($1,$2,$3,$4,$5,$6)',
    [prospectAuditOrg,id,'Quota Test','approved',{},'a'.repeat(64)]);
  await pg.query('insert into quack.website_audit_snapshots(org_id,id,revision,name,payload,approved_by) values($1,$2,1,$3,$4,$5)',
    [prospectAuditOrg,id,'Quota Test',{},ids.agency]);
  const email='/api/orgs/'+prospectAuditOrg+'/audit-review/'+id+'/request/email';
  const held=(await call('POST',email,'agency',{revision:1,confirmed:true})).json();
  assert.equal(held.state,'queued');
  assert.equal(held.errorCode,'monthly_quota_exceeded');
  assert.equal(new Date(held.retryAt).getUTCDate(),1);
  const recover=()=>recoverAuditMail(pgPool(pg),settings);
  assert.equal((await recover()).state,'idle');
  assert.equal(state.emails.length,1);
  await pg.query("update quack.website_audit_mail set retry_at=now()-interval '5 minutes',last_attempt_at=now()-interval '3 minutes',created_at=now()-interval '30 days'");
  state.mailQuota=false;
  assert.equal((await recover()).state,'accepted');
  assert.equal((await recover()).state,'accepted');
  assert.equal((await recover()).state,'idle');
  assert.equal(state.emails.length,3);
  assert.deepEqual((await pg.query('select kind,state,attempts from quack.website_audit_mail order by kind')).rows,
    [{kind:'acknowledgement',state:'accepted',attempts:2},{kind:'report',state:'accepted',attempts:1}]);
});

test('audit live settings reject staging and email templates escape prospect input',()=>{
  const settings={...env,NODE_ENV:'production',PORTAL_ORIGIN:'https://quack-portal-staging.example.com',
    SUPABASE_URL:'https://database.example.com',
    AUDIT_CRM_ORG_ID:ids.a,CRM_AUDIT_WRITE_LOCATION:'locA',CRM_AUDIT_HIGHLEVEL_TOKEN:'synthetic-write-token'};
  assert.throws(()=>config({...settings,CRM_AUDIT_WRITE_MODE:'live'}),/Live audit CRM/);
  assert.throws(()=>config({...settings,AUDIT_EMAIL_MODE:'live',AUDIT_EMAIL_FROM:'sender@example.com',AUDIT_RESEND_API_KEY:'mock-audit'}),/Live audit mail/);
  assert.throws(()=>config({...settings,PORTAL_ORIGIN:'https://portal.example.com',AUDIT_EMAIL_MODE:'live',
    AUDIT_EMAIL_FROM:'sender@example.com',RESEND_API_KEY:'mock-auth'}),/Live audit mail/);
  assert.equal(config(settings).CRM_AUDIT_WRITE_MODE,'disabled');
  const content=auditEmailPreview({email:'synthetic@example.invalid',name:'Fallback',first_name:'<img src=x>',
    business_name:'Test & "Company"'},'report');
  assert.match(content.html,/Hi &lt;img src=x&gt;/);
  assert.match(content.html,/Test &amp; &quot;Company&quot;/);
  assert.doesNotMatch(content.html,/<img|href=/);
  assert.match(content.text,/\[Private report link\]/);
});

test('workspace CRM renders synchronized records and a usable mobile pipeline in Chrome',{skip:!process.env.PLAYWRIGHT_BROWSER},async t=>{
  testCrmProvider(t);
  const {app,call}=await fixture(t,{local:true,crm:crmFixture});
  const base='/api/orgs/'+ids.a+'/crm';
  assert.equal((await call('POST',base+'/connect','agency',{provider:'highlevel',accountId:'locA'})).statusCode,200);
  assert.equal((await call('PUT',base+'/settings','agency',{clientAccess:true,mapping:null})).statusCode,200);
  assert.equal((await call('POST',base+'/sync','agency')).statusCode,200);
  await app.listen({port:4186,host:'127.0.0.1'});
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_BROWSER==='bundled'?undefined:process.env.PLAYWRIGHT_BROWSER});
  try {
    const page=await browser.newPage({viewport:{width:1365,height:900}});
    page.setDefaultTimeout(7000);
    await page.request.post('http://127.0.0.1:4186/api/auth/sign-in',{headers:{origin:'http://127.0.0.1:4186'},
      data:{email:'alice@example.test',password:'valid-password'}});
    await page.goto('http://127.0.0.1:4186/#crm');
    await page.getByRole('heading',{name:'Contact acquisition',exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Manage connection'}).count(),0);
    await page.getByRole('button',{name:'Contacts',exact:true}).click();
    await page.getByRole('searchbox',{name:'Search contacts'}).fill('test100');
    await page.getByRole('button',{name:'Apply filters'}).click();
    await page.getByRole('button',{name:'Contact 100',exact:true}).click();
    await page.getByRole('dialog').getByText('test100@example.invalid',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Close dialog'}).click();
    await page.setViewportSize({width:390,height:844});
    await page.getByRole('button',{name:'Sales pipeline',exact:true}).click();
    await page.getByText('Test opportunity',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  } finally { await browser.close(); }
});

test('staging audit simulation and lists use the portal shell without contacting a mail provider',{skip:!process.env.PLAYWRIGHT_BROWSER},async t=>{
  t.mock.method(globalThis,'fetch',async()=>{assert.fail('Staging simulation must make no outbound request');});
  const {app,call,pg}=await fixture(t,{local:true,auditKey:'19'.repeat(32),crm:{...crmFixture,AUDIT_EMAIL_MODE:'simulate'}});
  const id='40000000-0000-4000-8000-000000000090';
  const body={id,firstName:'Example',lastName:'Contact',businessName:'Native Audit Fixture',email:'fixture@example.invalid',
    phone:'0400000000',websiteUrl:'https://example.com/',consent:{auditContact:true,privacyNoticeVersion:'v1'}};
  const apiRoot='/api/orgs/'+prospectAuditOrg+'/audit-review/'+id;
  assert.equal((await call('POST','/api/audit-workflow/requests',null,body,{authorization:'Bearer '+crmFixture.AUDIT_REQUEST_KEY})).statusCode,201);
  assert.equal((await pg.query("select state from quack.website_audit_mail where kind='acknowledgement'")).rows[0].state,'simulated');
  assert.equal((await call('GET','/agency/audits')).headers.location,'/#audit-desk');
  assert.equal((await call('GET','/orgs/'+ids.a+'/audits')).headers.location,'/#approved-reports/'+ids.a);
  await app.listen({port:4186,host:'127.0.0.1'});
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_BROWSER==='bundled'?undefined:process.env.PLAYWRIGHT_BROWSER});
  try {
    const origin='http://127.0.0.1:4186';
    const page=await browser.newPage({viewport:{width:1365,height:900}});
    page.setDefaultTimeout(8000);
    await page.request.post(origin+'/api/auth/sign-in',{headers:{origin},data:{email:'agency@example.test',password:'valid-password'}});
    await page.goto(origin+'/agency/audits');
    await page.getByRole('heading',{name:'Agency Audit Desk',exact:true}).waitFor();
    await page.getByRole('link',{name:'Open review',exact:true}).click();
    await page.getByRole('heading',{name:'Example Contact'}).waitFor();
    assert.equal(await page.getByRole('link',{name:'Agency Audit Desk'}).getAttribute('aria-current'),'page');
    await page.getByRole('link',{name:'Approved Reports'}).click();
    await page.getByRole('heading',{name:'Approved Reports',exact:true}).waitFor();
    await page.getByLabel('Switch organisation').selectOption(ids.b);
    await page.getByText('Approved audit reports for Organisation B.',{exact:true}).waitFor();
    const guest=await browser.newPage();
    await guest.goto(origin+'/audit/shared/'+id);
    assert.equal(await guest.locator('.sidebar').count(),0);
  } finally {await browser.close();}
  await pg.query('insert into quack.website_audit_drafts(org_id,id,name,status,payload,delivery_hash) values($1,$2,$3,$4,$5,$6)',
    [prospectAuditOrg,id,'Synthetic','approved',{},'a'.repeat(64)]);
  await pg.query('insert into quack.website_audit_snapshots(org_id,id,revision,name,payload,approved_by) values($1,$2,1,$3,$4,$5)',
    [prospectAuditOrg,id,'Synthetic',{},ids.agency]);
  assert.equal((await call('POST',apiRoot+'/request/email','staff',{revision:1,confirmed:true})).json().state,'simulated');
  assert.equal((await call('POST',apiRoot+'/request/email','staff',{revision:1,confirmed:true})).json().state,'simulated');
  const request=(await pg.query('select sent_at,delivery_id from quack.website_audit_requests where id=$1',[id])).rows[0];
  assert.deepEqual(request,{sent_at:null,delivery_id:null});
  assert.equal((await call('GET','/api/agency/audits?status=approved','agency')).json().audits[0].id,id);
});

test('recovery email distinguishes upstream failures without exposing recipient-specific errors',async t=>{
  let upstream;
  t.mock.method(globalThis,'fetch',async input=>{
    const url=new URL(input);
    assert.equal(url.pathname,'/auth/v1/recover');
    assert.equal(url.searchParams.get('redirect_to'),env.PORTAL_ORIGIN+'/');
    return upstream?Response.json({code:upstream.code,message:upstream.message},
      {status:upstream.status,headers:{'x-supabase-api-version':'2024-01-01'}}):Response.json({});
  });
  const {call}=await fixture(t,{identity:{recover:supabaseIdentity(env).recover}});
  const send=()=>call('POST','/api/auth/recover',null,{email:'fixture@example.test'});
  assert.equal((await send()).statusCode,204);
  upstream={status:429,code:'over_email_send_rate_limit',message:'For security purposes, you can only request this after 30 seconds.'};
  assert.equal((await send()).statusCode,204);
  upstream={status:400,code:'email_address_not_authorized',message:'Private upstream recipient detail'};
  assert.equal((await send()).statusCode,204);
  upstream={status:429,code:'over_email_send_rate_limit',message:'email rate limit exceeded'};
  assert.equal((await send()).statusCode,204);
  upstream={status:429,code:'over_request_rate_limit',message:'Request rate limit reached'};
  const limited=await send();
  assert.equal(limited.statusCode,429);
  assert.equal(limited.json().error.code,'recovery_rate_limited');
  upstream={status:500,code:'unexpected_failure',message:'Private SMTP detail'};
  assert.equal((await send()).statusCode,204);
  upstream={status:503,code:'unexpected_failure',message:'Private SMTP detail'};
  const unavailable=await send();
  assert.equal(unavailable.statusCode,503);
  assert.equal(unavailable.json().error.code,'recovery_unavailable');
  assert.doesNotMatch(unavailable.body,/Private SMTP detail|fixture@example/);
});

test('Supabase verifyOtp and password update stay bound to the recovered session',async t=>{
  const calls=[];
  const user={id:ids.alice,email:'alice@example.test',email_confirmed_at:'2026-11-23T00:00:00Z'};
  t.mock.method(globalThis,'fetch',async (input,init)=>{
    const path=new URL(input).pathname;
    calls.push({path,method:init.method});
    if (path==='/auth/v1/verify') {
      const {token_hash,type,email}=JSON.parse(init.body);
      assert.deepEqual({token_hash,type,email},{token_hash:'test-token-hash',type:'recovery',email:undefined});
      return Response.json({...session('recovery-alice'),user});
    }
    assert.equal(path,'/auth/v1/user');
    assert.equal(new Headers(init.headers).get('Authorization'),'Bearer recovery-alice');
    if (init.method==='PUT') assert.deepEqual(JSON.parse(init.body),{password:'a new fixture password'});
    return Response.json(user);
  });
  const auth=supabaseIdentity(env);
  const verified=await auth.verify('test-token-hash','recovery');
  assert.deepEqual(await auth.user(verified.access_token),{id:ids.alice,email:'alice@example.test'});
  await auth.password(verified.access_token,'a new fixture password');
  assert.deepEqual(calls.map(row=>[row.path,row.method]),[['/auth/v1/verify','POST'],['/auth/v1/user','GET'],['/auth/v1/user','PUT']]);
});

function recoveryIdentity() {
  let password='valid-password', active=false;
  const grants=new Set(['fixture-invite','fixture-recovery']);
  const sent=[];
  return {sent,identity:{
    async recover(email) { sent.push(email); },
    async verify(token,type) {
      if (token!=='fixture-'+type||!grants.delete(token)) return null;
      active=true;
      return session('recovery-alice');
    },
    async user(token) {
      return token==='alice'||token==='recovery-alice'&&active?{id:ids.alice,email:'alice@example.test'}:null;
    },
    async signIn(email,value) {return email==='alice@example.test'&&value===password?session('alice'):null;},
    async password(token,value) {assert.equal(token,'recovery-alice'); assert.ok(active); password=value;},
    async revoke(token) {if (token==='recovery-alice') active=false;}
  }};
}

test('verified recovery and invite cookies only permit password setup for their owner',async t=>{
  const {identity}=recoveryIdentity();
  const {call}=await fixture(t,{identity});
  const update='/api/auth/recovery-password';
  const body={password:'a new fixture password'};
  assert.equal((await call('PUT',update,null,body)).statusCode,401);
  assert.equal((await call('PUT',update,'alice',body)).statusCode,401);
  assert.equal((await call('PUT',update,null,body,{cookie:'__Host-quack_recovery=recovery-alice'})).statusCode,401);
  assert.equal((await call('POST','/api/auth/verify',null,{type:'recovery',token:'expired-fixture'})).json().error.code,'recovery_expired');
  const verify=await call('POST','/api/auth/verify',null,{type:'invite',token:'fixture-invite'});
  assert.equal(verify.statusCode,204,verify.body);
  const issued=verify.cookies.find(item=>item.name==='__Host-quack_recovery');
  assert.ok(issued.httpOnly&&issued.secure&&issued.sameSite==='Strict'&&issued.maxAge===600);
  assert.ok(verify.cookies.filter(item=>item.name!=='__Host-quack_recovery').every(item=>item.value===''));
  const headers={cookie:issued.name+'='+encodeURIComponent(issued.value)};
  assert.equal((await call('GET','/api/auth/recovery-session',null,undefined,headers)).statusCode,204);
  assert.equal((await call('GET','/api/me',null,undefined,headers)).statusCode,401);
  assert.equal((await call('POST','/api/auth/refresh',null,undefined,headers)).statusCode,401);
  assert.equal((await call('PUT',update,null,body,{...headers,origin:'https://elsewhere.test'})).statusCode,403);
  assert.equal((await call('PUT',update,null,{...body,email:'other@example.test'},headers)).statusCode,400);
  assert.equal((await call('PUT',update,null,body,headers)).statusCode,204);
  assert.equal((await call('PUT',update,null,body,headers)).statusCode,401);
  assert.equal((await call('POST','/api/auth/verify',null,{type:'invite',token:'fixture-invite'})).statusCode,401);
  assert.equal((await call('POST','/api/auth/sign-in',null,{email:'alice@example.test',password:body.password})).statusCode,204);
});

test('Chrome completes password recovery, blocks mismatched passwords, and signs in normally',
  {skip:!process.env.PLAYWRIGHT_BROWSER},async t=>{
    const {identity,sent}=recoveryIdentity();
    const {app}=await fixture(t,{local:true,identity});
    const origin=await app.listen({host:'127.0.0.1',port:4186});
    const executable=process.env.PLAYWRIGHT_BROWSER;
    const browser=await chromium.launch(executable==='bundled'?{}:{executablePath:executable});
    t.after(()=>browser.close());
    const page=await browser.newPage();
    await page.goto(origin+'/#access_token=legacy-fixture&refresh_token=legacy-fixture&type=recovery');
    await page.getByText('This email link cannot set a password. Request a fresh password reset link.').waitFor();
    assert.equal(new URL(page.url()).hash,'');
    await page.getByLabel('Email',{exact:true}).fill('alice@example.test');
    await page.getByRole('button',{name:'Send reset email'}).click();
    await page.getByRole('heading',{name:'Check your email'}).waitFor();
    assert.deepEqual(sent,['alice@example.test']);

    await page.goto(origin+'/?token_hash=expired-fixture&type=recovery');
    await page.getByRole('button',{name:'Continue'}).click();
    await page.getByText('This password link has expired or already been used. Request a new link.').waitFor();
    await page.goto(origin+'/#auth=type=recovery&token_hash=fixture-recovery');
    await page.getByRole('heading',{name:'Confirm email link'}).waitFor();
    assert.equal(new URL(page.url()).hash,'');
    await page.getByRole('button',{name:'Continue'}).click();
    await page.getByRole('heading',{name:'Set new password'}).waitFor();
    await page.reload();
    const password='a new fixture password';
    const field=page.getByLabel('New password',{exact:true});
    await field.fill(password);
    const confirmation=page.getByLabel('Confirm new password',{exact:true});
    await confirmation.fill('a different fixture password');
    const verify=page.getByRole('button',{name:'Show passwords'});
    await verify.click();
    assert.equal(await field.getAttribute('type'),'text');
    await verify.click();
    await page.getByRole('button',{name:'Save password'}).click();
    await page.getByRole('alert').getByText('The passwords do not match.').waitFor();
    const capture=process.env.QUACK_AUTH_CAPTURE_DIR;
    if (capture) {
      await field.clear();
      await confirmation.clear();
      await page.screenshot({path:join(capture,'quack-password-desktop.png')});
      await page.setViewportSize({width:390,height:844});
      await page.screenshot({path:join(capture,'quack-password-mobile.png')});
      await field.fill(password);
    }
    await confirmation.fill(password);
    await page.getByRole('button',{name:'Save password'}).click();
    await page.getByText('Password saved. Sign in with your new password.').waitFor();
    assert.equal((await page.request.get(origin+'/api/me')).status(),401);
    await page.getByLabel('Email',{exact:true}).fill('alice@example.test');
    await page.getByLabel('Password',{exact:true}).fill(password);
    await page.getByRole('button',{name:'Sign in',exact:true}).click();
    await page.getByRole('heading',{name:'Organisation A',exact:true}).waitFor();
  });

test('signed intake, deduplicated persistence and tenant-scoped enquiry edits',async t=>{
  const {pg,call,ingest,body}=await fixture(t);
  const a=await ingest(ids.siteA);
  const b=await ingest(ids.siteB);
  assert.equal(a.statusCode,201,a.body);
  assert.equal(b.statusCode,201,b.body);
  const id=a.json().id, foreign=b.json().id;
  assert.equal((await ingest(ids.siteA)).json().duplicate,true);
  assert.equal((await ingest(ids.siteA,{...body,message:'Changed'})).statusCode,409);
  assert.equal((await ingest(ids.siteB,body,{signedAs:ids.siteA})).statusCode,401);
  assert.equal((await ingest(ids.siteA,body,{timestamp:'1234567890'})).statusCode,401);
  const list='/api/orgs/'+ids.a+'/enquiries';
  const own=await call('GET',list+'?limit=1&search=Repair%20%26%20Co&source=Referral&sort=name','alice');
  assert.equal(own.statusCode,200,own.body);
  assert.equal(own.json().items[0].company,'Repair & Co');
  const withNoCompany=await ingest(ids.siteA,{...body,company:undefined,submissionId:'older-client-format'});
  assert.equal(withNoCompany.statusCode,201,withNoCompany.body);
  const noCompany=await call('GET',list+'/'+withNoCompany.json().id,'alice');
  assert.equal(noCompany.json().company,null);
  assert.equal((await ingest(ids.siteA,{...body,company:'x'.repeat(151),submissionId:'invalid-company'})).statusCode,400);
  assert.deepEqual(own.json().items.map(lead=>[lead.id,lead.page]),[[id,'https://example.test/contact']]);
  assert.equal((await call('GET','/api/orgs/'+ids.b+'/enquiries','alice')).statusCode,403);
  assert.equal((await call('GET','/api/orgs/'+ids.b+'/workspace','alice')).statusCode,403);
  assert.equal((await call('GET',list+'/'+foreign,'alice')).statusCode,404);
  assert.equal((await call('PATCH',list+'/'+foreign,'alice',{status:'Won'})).statusCode,404);
  assert.equal((await call('PATCH','/api/orgs/'+ids.b+'/enquiries/'+foreign,'alice',{status:'Won'})).statusCode,403);
  assert.equal((await call('PATCH',list+'/'+id,'viewer',{status:'Won'})).statusCode,403);
  assert.equal((await call('GET',list+'/'+id,'viewer')).statusCode,403);
  assert.equal((await call('GET',list,'viewer')).statusCode,403);
  assert.equal((await call('PATCH',list+'/'+id,'alice',{status:'Won',assignedUser:ids.bob})).statusCode,400);
  const saved=await call('PATCH',list+'/'+id,'alice',{status:'Won',saleValue:425.50,override:'High Potential',note:'Confirmed with the customer.'});
  assert.equal(saved.statusCode,200,saved.body);
  assert.equal(saved.json().saleValue,425.50);
  assert.equal(saved.json().saleCurrency,'AUD');
  assert.deepEqual(saved.json().notes,['Confirmed with the customer.']);
  assert.equal((await call('GET',list+'/'+id,'alice')).json().status,'Won');
  await pg.exec("begin; set local role quack_runtime");
  await pg.query("select set_config('quack.org_id',$1,true)",[ids.a]);
  assert.deepEqual((await pg.query('select id from quack.enquiries order by id')).rows.map(row=>row.id),[id,withNoCompany.json().id].sort());
  await pg.exec('rollback');
});

test('a reused PostgreSQL connection never inherits tenant context from a committed or rolled-back request',async t=>{
  const {pg}=await fixture(t);
  const pool=pgPool(pg);
  const context=async db=>(await db.query(`select current_user as role,
    nullif(current_setting('quack.org_id',true),'') as org,
    nullif(current_setting('quack.user_id',true),'') as actor`)).rows[0];

  await transaction(pool,async db=>{
    await scope(db,'org_id',ids.a);
    await scope(db,'user_id',ids.alice);
    assert.deepEqual(await context(db),{role:'quack_runtime',org:ids.a,actor:ids.alice});
  });
  assert.notEqual((await context(pg)).role,'quack_runtime');
  await assert.rejects(transaction(pool,async db=>{
    assert.deepEqual(await context(db),{role:'quack_runtime',org:null,actor:null});
    await scope(db,'org_id',ids.b);
    await scope(db,'user_id',ids.bob);
    throw new Error('Force rollback');
  }),/Force rollback/);
  await transaction(pool,async db=>{
    assert.deepEqual(await context(db),{role:'quack_runtime',org:null,actor:null});
  });
});

test('documented Apps Script byte signing accepts Unicode contact fields',async t=>{
  const {call,body}=await fixture(t);
  const handoff=await readFile(new URL('../GOOGLE_APPS_SCRIPT_INTEGRATION.md',import.meta.url),'utf8');
  const source=handoff.match(/```javascript\r?\n([\s\S]+?)\r?\n```/)[1];
  const properties={
    QUACK_PORTAL_BASE_URL:env.PORTAL_ORIGIN,
    QUACK_WEBSITE_ID:ids.siteA,
    QUACK_SIGNING_KEY_HEX:siteSecret(env.INGESTION_MASTER_KEY,ids.siteA,ids.version),
    QUACK_TIMESTAMP_HEADER:'X-Quack-Timestamp',
    QUACK_SIGNATURE_HEADER:'X-Quack-Signature'
  };
  const signedBytes=bytes=>Array.from(new Int8Array(bytes));
  let delivered;
  const send=runInNewContext(source+'\nsendQuackPortalDelivery',{
    PropertiesService:{getScriptProperties:()=>({getProperty:key=>properties[key]})},
    Utilities:{
      newBlob:()=>({setDataFromString:(value,charset)=>{
        assert.equal(charset,'UTF-8');
        return {getBytes:()=>signedBytes(Buffer.from(value,'utf8'))};
      }}),
      computeHmacSha256Signature:(canonical,key)=>signedBytes(createHmac('sha256',Buffer.from(key)).update(Buffer.from(canonical)).digest())
    },
    UrlFetchApp:{fetch:(url,options)=>{
      delivered={url,options};
      return {getResponseCode:()=>201,getContentText:()=>JSON.stringify({id:'test-stub',duplicate:false})};
    }}
  });
  const raw=JSON.stringify({...body,name:'Renée Lee',phone:'0400 000 123',company:'Café 鴨',message:'Please quote for a repair in the suburb of West End. Thanks 🦆'});
  send(raw);
  const {url,options}=delivered;
  assert.equal(url,properties.QUACK_PORTAL_BASE_URL+'/api/forms/'+ids.siteA+'/submissions');
  const rawBytes=Buffer.from(options.payload);
  assert.deepEqual(rawBytes,Buffer.from(raw));
  const headers={...options.headers,'content-type':options.contentType};
  const accept=await call('POST',new URL(url).pathname,null,rawBytes,headers);
  assert.equal(accept.statusCode,201,accept.body);
  assert.equal((await call('POST',new URL(url).pathname,null,rawBytes,headers)).statusCode,200);
  const enquiry=await call('GET','/api/orgs/'+ids.a+'/enquiries/'+accept.json().id,'alice');
  assert.equal(enquiry.statusCode,200,enquiry.body);
  assert.equal(enquiry.json().company,'Café 鴨');
  assert.equal(enquiry.json().phone,'0400 000 123');
});

test('archived workspaces are hidden and reject direct access, invitations, intake and reporting jobs',async t=>{
  const {call,pg,ingest}=await fixture(t);
  const base='/api/orgs/'+ids.a;
  const invite=(await call('POST',base+'/invitations','alice',{email:'invited@example.test',role:'member'})).json();
  const [id,token]=new URL(invite.url).hash.slice(8).split('.');
  await pg.query(`insert into quack.connections(org_id,provider,status,external_id,encrypted_refresh)
    values($1,'ga4','error','properties/765','synthetic')`,[ids.a]);
  assert.equal((await call('GET','/api/agency/google-sync-failures','agency')).json().length,1);
  await assert.rejects(transaction(pgPool(pg),async db=>{
    await scope(db,'org_id',ids.a);
    await db.query('update quack.organisations set archived_at=now() where id=$1',[ids.a]);
  }),error=>error.code==='42501');
  await pg.query('update quack.organisations set archived_at=now() where id=$1',[ids.a]);
  assert.deepEqual((await call('GET','/api/me','agency')).json().organisations.map(org=>org.id),[ids.b]);
  assert.deepEqual((await call('GET','/api/me','alice')).json().organisations,[]);
  assert.equal((await call('GET',base+'/workspace','agency')).statusCode,404);
  assert.equal((await call('GET',base+'/workspace','alice')).statusCode,404);
  assert.equal((await call('POST','/api/invitations/inspect',null,{id,token})).statusCode,404);
  assert.equal((await call('POST','/api/invitations/accept','invited',{id,token})).statusCode,404);
  assert.equal((await ingest(ids.siteA)).statusCode,401);
  assert.equal((await ingest(ids.siteB)).statusCode,201);
  assert.deepEqual((await call('GET','/api/agency/google-sync-failures','agency')).json(),[]);
  assert.equal((await pg.query('select * from quack.next_google_sync(true,true)')).rows.length,0);
  assert.equal((await pg.query('select 1 from quack.connections where org_id=$1',[ids.a])).rows.length,1);
  assert.equal((await pg.query('select 1 from quack.invitations where org_id=$1',[ids.a])).rows.length,1);
});

test('membership invitation, agency boundaries, support, upgrades, projects and revocation',async t=>{
  const {call}=await fixture(t);
  const base='/api/orgs/'+ids.a;
  const newOrg={name:'Third Workspace',kind:'shop',domain:'https://shop.example.test'};
  assert.equal((await call('POST','/api/agency/organisations','alice',newOrg)).statusCode,403);
  assert.equal((await call('POST','/api/agency/organisations','agency',newOrg)).statusCode,201);
  const issue=await call('POST',base+'/invitations','alice',{email:'invited@example.test',role:'member'});
  assert.equal(issue.statusCode,201,issue.body);
  const [id,token]=issue.json().url.split('#invite=')[1].split('.');
  assert.equal((await call('POST','/api/invitations/accept','bob',{id,token})).statusCode,404);
  assert.equal((await call('POST','/api/invitations/accept','invited',{id,token})).statusCode,200);
  assert.equal((await call('POST','/api/invitations/accept','invited',{id,token})).statusCode,404);
  const request={type:'Technical support',subject:'Website update',details:'Please update opening hours.'};
  assert.equal((await call('POST',base+'/requests','viewer',request)).statusCode,403);
  const support=await call('POST',base+'/requests','invited',request);
  assert.equal(support.statusCode,201,support.body);
  const requestId=support.json().id;
  const foreign=await call('POST','/api/orgs/'+ids.b+'/requests','bob',request);
  assert.equal((await call('PATCH',base+'/requests/'+foreign.json().id,'invited',{reply:'Comment'})).statusCode,404);
  assert.equal((await call('PATCH',base+'/requests/'+requestId,'invited',{status:'Resolved'})).statusCode,403);
  assert.equal((await call('PATCH',base+'/requests/'+requestId,'agency',{status:'In progress',reply:'We are investigating.'})).statusCode,200);
  const upgrade=await call('POST',base+'/requests','alice',{type:'Service upgrade',subject:'Website Care',details:'Please contact us.',serviceId:'care'});
  assert.equal(upgrade.statusCode,201,upgrade.body);
  assert.equal((await call('PUT',base+'/entitlements/care','alice',{status:'Active'})).statusCode,403);
  assert.equal((await call('PUT',base+'/entitlements/care','agency',{status:'Active'})).statusCode,200);
  const projectId='40000000-0000-4000-8000-000000000001';
  const project={name:'Website launch',status:'In progress',description:'Launch checklist.',milestones:[{name:'Review',complete:true}]};
  assert.equal((await call('PUT',base+'/projects/'+projectId,'agency',project)).statusCode,200);
  const workspace=await call('GET',base+'/workspace','alice');
  assert.equal(workspace.statusCode,200,workspace.body);
  assert.equal(workspace.json().projects[0].name,project.name);
  assert.equal(workspace.json().requests.find(item=>item.id===requestId).replies[0],'We are investigating.');
  assert.equal(workspace.json().services.find(item=>item.id==='care').status,'Active');
  assert.equal((await call('DELETE',base+'/members/'+ids.invited,'alice')).statusCode,204);
  assert.equal((await call('GET',base+'/workspace','invited')).statusCode,403);
  assert.equal((await call('GET',base+'/attachments/'+requestId,'alice')).statusCode,404);
});

test('Google OAuth state, cached reports, quota backoff and disconnection',async t=>{
  let reports=0, quota=false, revocations=0, grants=0;
  const gaResult=values=>({rows:[{metricValues:values.map(value=>({value:String(value)}))}],metadata:{timeZone:'Australia/Brisbane'}});
  const google=googleClient({id:'google-test',secret:'google-test-secret',callback:env.PORTAL_ORIGIN+'/api/google/callback'},
    async (address,options)=>{
      const url=new URL(address);
      if (url.pathname==='/token') {
        assert.equal(options.redirect,'manual');
        const type=options.body.get('grant_type');
        if (type==='refresh_token') {
          assert.equal(options.body.get('refresh_token'),'private-refresh');
          return Response.json({access_token:'mock-access'});
        }
        grants++;
        assert.equal(options.body.get('code'),'mock-code');
        assert.match(options.body.get('code_verifier'),/^[A-Za-z0-9_-]{43}$/);
        return Response.json({access_token:'mock-access',refresh_token:'private-refresh',
          scope:'https://www.googleapis.com/auth/analytics.readonly'});
      }
      if (url.pathname==='/revoke') { revocations++; return new Response(null,{status:200}); }
      assert.equal(options.headers.Authorization,'Bearer mock-access');
      if (url.pathname.endsWith('/accountSummaries')) return Response.json({
        accountSummaries:[{propertySummaries:[{property:'properties/123',displayName:'Client site'}]}]
      });
      reports++;
      if (quota) return new Response(null,{status:429});
      const body=JSON.parse(options.body);
      assert.equal(url.pathname,'/v1beta/properties/123:runReport');
      if (!body.dimensions) return Response.json(gaResult([100,75,30,0.3,6]));
      return Response.json({ rows:[{dimensionValues:[{value:body.dimensions[0].name==='date'?'20261102':'Organic Search'}],
        metricValues:[{value:'45'}]}] });
    });
  const {call,pg}=await fixture(t,{google});
  const base='/api/orgs/'+ids.a, ga=base+'/google/ga4';
  const start=await call('POST',ga+'/start','alice');
  assert.equal(start.statusCode,200,start.body);
  const auth=new URL(start.json().url),state=auth.searchParams.get('state');
  assert.equal(auth.searchParams.get('code_challenge_method'),'S256');
  assert.equal((await call('GET','/api/google/callback?'+new URLSearchParams({code:'mock-code',state}))).statusCode,303);
  const complete={code:'mock-code',state};
  assert.equal((await call('POST','/api/google/complete','bob',complete)).statusCode,403);
  const linked=await call('POST','/api/google/complete','alice',complete);
  assert.equal(linked.statusCode,200,linked.body);
  assert.equal((await call('POST','/api/google/complete','alice',complete)).statusCode,404);
  assert.equal(grants,1);
  const stored=(await pg.query('select encrypted_refresh from quack.connections')).rows[0].encrypted_refresh;
  assert.ok(!stored.includes('private-refresh'));
  assert.equal((await call('GET',ga+'/properties','alice')).json()[0].id,'properties/123');
  assert.equal((await call('PUT',ga+'/property','alice',{property:'properties/999'})).statusCode,404);
  assert.equal((await call('PUT',ga+'/property','alice',{property:'properties/123'})).statusCode,200);
  const range={start:'2026-11-01',end:'2026-11-07'};
  assert.equal((await call('POST',ga+'/sync','viewer',range)).statusCode,403);
  const result=await call('POST',ga+'/sync','alice',range);
  assert.equal(result.statusCode,200,result.body);
  assert.equal((await call('POST',ga+'/sync','alice',range)).json().cached,true);
  assert.equal(reports,5);
  const path=base+'/reports?'+new URLSearchParams(range);
  const loaded=await call('GET',path,'viewer');
  assert.equal(loaded.json().reports[0].payload.totals.sessions,100);
  assert.equal((await call('GET',path,'bob')).statusCode,403);
  quota=true;
  const prior={start:'2026-10-25',end:'2026-10-31'};
  assert.equal((await call('POST',ga+'/sync','alice',prior)).json().error.code,'google_quota');
  assert.equal((await call('POST',ga+'/sync','alice',prior)).statusCode,429);
  assert.equal((await call('GET',base+'/workspace','alice')).json().connections[0].status,'error');
  assert.equal((await call('DELETE',ga,'alice')).statusCode,200);
  assert.equal(revocations,1);
  assert.deepEqual((await call('GET',path,'alice')).json().reports,[]);
});

test('agency Google properties and reports are assigned to exactly one workspace',async t=>{
  const provider=googleClient({id:'agency-test',secret:'agency-test-secret',callback:env.PORTAL_ORIGIN+'/api/google/callback'},
    async()=>{throw new Error('Unexpected Google transport request');});
  let failReport=false,failRevoke=false,revocations=0;
  const refreshTokens=[];
  Object.assign(provider,{
    async exchange(grant,code,verifier) {
      assert.equal(grant,'agency');
      assert.equal(code,'agency-mock-code');
      assert.match(verifier,/^[A-Za-z0-9_-]{43}$/);
      return 'mock-agency-refresh';
    },
    async refresh(token) {
      refreshTokens.push(token);
      return {access_token:'in-memory-google-access',refresh_token:'rotated-agency-refresh'};
    },
    async discover(providerName,access) {
      assert.equal(access,'in-memory-google-access');
      return providerName==='ga4'?[{id:'properties/100',name:'Agency-visible test A'},{id:'properties/200',name:'Agency-visible test B'}]:
        [{id:'sc-domain:a.example',name:'Search test A'}];
    },
    async inspectGA4(_access,property) {
      const hostname=property==='properties/100'?'a.example':'b.example';
      return {name:property,streams:[{type:'WEB_DATA_STREAM',webStreamData:{defaultUri:'https://'+hostname}}]};
    },
    async report(providerName,_access,property,range) {
      if (failReport) throw new Error('Unexpected provider failure');
      return {source:providerName,range,totals:{sessions:property==='properties/100'?100:200}};
    },
    async revoke(token) {
      assert.equal(token,'rotated-agency-refresh');
      if (failRevoke) throw new HttpError(502,'google_unavailable','Google reporting is temporarily unavailable.');
      revocations++;
    }
  });
  const {call,pg}=await fixture(t,{google:provider});
  const a='/api/orgs/'+ids.a, b='/api/orgs/'+ids.b, account='/agency-google';
  const property=account+'/ga4/property', listing=account+'/ga4/properties';
  const put=(base,id,user='agency')=>call('PUT',base+property,user,{property:id});
  const status=await call('GET',a+account,'agency');
  assert.equal(status.json().configured,true);
  assert.equal(status.json().connectedAt,null);
  assert.equal((await call('GET',a+account,'alice')).statusCode,403);
  assert.equal((await call('POST',a+account+'/start','staff')).statusCode,403);
  const started=await call('POST',a+account+'/start','agency');
  assert.equal(started.statusCode,200,started.body);
  const consent=new URL(started.json().url);
  assert.equal(consent.searchParams.get('scope'),'https://www.googleapis.com/auth/analytics.readonly https://www.googleapis.com/auth/webmasters.readonly');
  assert.equal(consent.searchParams.get('code_challenge_method'),'S256');
  const payload={state:consent.searchParams.get('state'),code:'agency-mock-code'};
  assert.equal((await call('POST','/api/agency/google/complete','alice',payload)).statusCode,403);
  const connected=await call('POST','/api/agency/google/complete','agency',payload);
  assert.equal(connected.statusCode,200,connected.body);
  assert.equal((await call('POST','/api/agency/google/complete','agency',payload)).statusCode,404);
  assert.equal((await call('GET',a+listing,'alice')).statusCode,403);
  assert.equal((await call('GET',a+listing,'agency')).json().length,2);
  assert.equal((await put(a,'properties/999')).statusCode,404);
  assert.equal((await put(a,'properties/100','alice')).statusCode,403);
  assert.equal((await put(a,'properties/100')).statusCode,200);
  assert.equal((await put(b,'properties/100')).statusCode,422);
  assert.equal((await call('PUT',b+account+'/gsc/property','agency',{property:'sc-domain:a.example'})).statusCode,422);
  const sameDomain=await call('POST',b+'/websites','agency',{domain:'https://a.example'});
  assert.equal(sameDomain.statusCode,201);
  assert.equal((await put(b,'properties/100')).statusCode,409);
  assert.equal((await put(b,'properties/200')).statusCode,200);
  const gsc=await call('PUT',a+account+'/gsc/property','agency',{property:'sc-domain:a.example'});
  assert.equal(gsc.statusCode,200,gsc.body);
  for (const user of ['alice','viewer','staff']) {
    const data=await call('GET',a+'/workspace',user);
    assert.equal(data.statusCode,200,data.body);
    assert.ok(data.json().connections.every(item=>item.agencyManaged&&item.propertyId===null));
    assert.doesNotMatch(data.body,/properties\/100|mock-agency-refresh|rotated-agency-refresh|Agency-visible test B/);
  }
  assert.equal((await call('GET',a+'/google/ga4/properties','alice')).statusCode,403);
  assert.equal((await call('POST',a+'/google/ga4/start','alice')).statusCode,409);
  assert.equal((await call('DELETE',a+'/google/ga4','alice')).statusCode,403);

  const range={start:'2026-11-18',end:'2026-11-21'};
  const reporting='?'+new URLSearchParams(range);
  const sync=(base,user='agency',provider='ga4',period=range)=>call('POST',base+'/google/'+provider+'/sync',user,period);
  assert.equal((await sync(a,'alice')).statusCode,403);
  for (const org of [a,b]) {
    const result=await sync(org);
    assert.equal(result.statusCode,200,result.body);
  }
  assert.equal((await sync(a,'agency','gsc')).statusCode,200);
  const ownReports=(await call('GET',a+'/reports'+reporting,'alice')).json().reports;
  assert.equal(ownReports[0].payload.totals.sessions,100);
  assert.equal(ownReports[0].propertyId,'properties/100');
  assert.ok(ownReports[0].lastSyncedAt);
  assert.doesNotMatch(JSON.stringify(ownReports),/properties\/200/);
  assert.equal((await call('GET',b+'/reports'+reporting,'bob')).json().reports[0].payload.totals.sessions,200);
  assert.equal((await call('GET',b+'/reports'+reporting,'alice')).statusCode,403);
  assert.ok(refreshTokens.includes('mock-agency-refresh')&&refreshTokens.includes('rotated-agency-refresh'));
  const encrypted=(await pg.query('select encrypted_refresh from quack.agency_google_grant')).rows[0].encrypted_refresh;
  assert.notEqual(encrypted,'rotated-agency-refresh');
  await pg.exec('begin; set local role quack_runtime');
  try {
    assert.equal((await pg.query('select count(*)::int as total from quack.agency_google_grant')).rows[0].total,0);
  } finally { await pg.exec('rollback'); }

  await pg.query("update quack.connections set quarantined_at=now() where org_id=$1 and provider='ga4'",[ids.b]);
  assert.deepEqual((await call('GET',b+'/reports'+reporting,'bob')).json().reports,[]);
  assert.equal((await sync(b)).json().error.code,'property_quarantined');
  assert.equal((await put(b,'properties/200')).json().error.code,'property_quarantined');
  assert.equal((await call('DELETE',b+property,'agency')).json().error.code,'property_quarantined');
  assert.equal((await pg.query('select count(*)::int as total from quack.reporting_snapshots where org_id=$1',[ids.b])).rows[0].total,1);
  await pg.query("update quack.connections set quarantined_at=null where org_id=$1 and provider='ga4'",[ids.b]);

  failReport=true;
  assert.equal((await sync(a,'agency','ga4',{...range,end:'2026-11-22'})).statusCode,502);
  const health=(await call('GET',a+'/workspace','agency')).json().connections.find(item=>item.provider==='ga4');
  assert.equal(health.errorCode,'google_sync');
  assert.equal(health.status,'error');
  assert.ok(health.lastSyncedAt);
  assert.equal(health.propertyId,'properties/100');
  assert.equal((await call('DELETE',a+property,'alice')).statusCode,403);
  assert.equal((await call('DELETE',a+property,'agency')).statusCode,200);
  assert.equal(revocations,0);
  assert.equal((await call('GET',b+'/reports'+reporting,'bob')).json().reports.length,1);
  assert.equal((await call('GET',a+'/reports'+reporting,'alice')).json().reports.length,1);
  failRevoke=true;
  assert.equal((await call('DELETE',a+account,'agency')).statusCode,502);
  assert.equal((await call('GET',b+'/reports'+reporting,'bob')).json().reports.length,1);
  failRevoke=false;
  assert.equal((await call('DELETE',a+account,'agency')).statusCode,200);
  assert.equal(revocations,1);
  for (const [org,user] of [[a,'alice'],[b,'bob']]) {
    assert.deepEqual((await call('GET',org+'/reports'+reporting,user)).json().reports,[]);
    assert.deepEqual((await call('GET',org+'/workspace',user)).json().connections,[]);
  }
});

test('website onboarding test is agency-only and keeps enquiries and keys private',async t=>{
  const {call,ingest,pg}=await fixture(t);
  const base='/api/orgs/'+ids.a, path=base+'/websites/'+ids.siteA;
  assert.equal((await call('POST',path+'/test','alice')).statusCode,403);
  assert.equal((await call('POST',base+'/websites/'+ids.siteB+'/test','agency')).statusCode,404);
  const tested=await call('POST',path+'/test','agency');
  assert.equal(tested.statusCode,200,tested.body);
  assert.deepEqual(Object.keys(tested.json()),['testedAt']);
  assert.ok(tested.json().testedAt);
  assert.equal((await pg.query('select count(*)::int as total from quack.enquiries')).rows[0].total,0);
  const site=(await call('GET',base+'/workspace','agency')).json().websites[0];
  assert.equal(site.lastTestAt,tested.json().testedAt);
  assert.equal((await call('GET',base+'/workspace','alice')).json().websites[0].lastTestAt,null);
  assert.equal((await call('POST',path+'/rotate-secret','agency')).statusCode,404);
  const key=await websiteSigningKey(pgPool(pg),env.INGESTION_MASTER_KEY,ids.a,ids.siteA);
  assert.equal(key,siteSecret(env.INGESTION_MASTER_KEY,ids.siteA,ids.version));
  assert.equal((await ingest(ids.siteA)).statusCode,201);
});

test('Google revocation accepts already-invalid grants and reports other failures',async ()=>{
  let reason='invalid_request';
  const google=googleClient({id:'test',secret:'test',callback:env.PORTAL_ORIGIN+'/api/google/callback'},
    async(_url,options)=>{
      assert.equal(options.redirect,'manual');
      return reason==='redirect'?Response.redirect('https://example.test/unexpected',307):Response.json({error:reason},{status:400});
    });
  await assert.rejects(google.revoke('test-refresh'),{statusCode:502});
  reason='redirect';
  await assert.rejects(google.revoke('test-refresh'),{statusCode:502});
  reason='invalid_token';
  await google.revoke('test-refresh');
});

test('Google distinguishes revoked grants and 403 quota errors from access denials',async ()=>{
  let reason='quotaExceeded';
  const google=googleClient({id:'test',secret:'test',callback:env.PORTAL_ORIGIN+'/api/google/callback'},async url=>
    String(url).includes('oauth2.googleapis.com')?Response.json({error:'invalid_grant'},{status:400}):
      Response.json({error:{errors:[{reason}]}},{status:403}));
  await assert.rejects(google.refresh('test-refresh'),{code:'google_reauthorise'});
  await assert.rejects(google.discover('gsc','test-access'),{code:'google_quota'});
  reason='forbidden';
  await assert.rejects(google.discover('gsc','test-access'),{code:'google_access'});
});

test('Search Console maps totals separately from queries and daily trends',async ()=>{
  const seen=[];
  const google=googleClient({id:'mock',secret:'mock',callback:'https://example.test/callback'},async (address,options)=>{
    const url=new URL(address);
    if (!options.body) return Response.json({siteEntry:[
      {siteUrl:'sc-domain:example.test',permissionLevel:'siteOwner'},
      {siteUrl:'sc-domain:unverified.test',permissionLevel:'siteUnverifiedUser'}
    ]});
    const body=JSON.parse(options.body);
    const dimension=body.dimensions?.[0]||'total';
    seen.push(dimension);
    assert.equal(body.dataState,'final');
    assert.match(url.pathname,/sc-domain%3Aexample.test/);
    const rows={total:[{clicks:54,impressions:1800,ctr:0.03,position:8.4}],
      date:[{keys:['2026-11-02'],clicks:10,impressions:200,ctr:0.05,position:7}],
      query:[{keys:['website repair'],clicks:3,impressions:50,ctr:0.06,position:6}],page:[]};
    return Response.json({rows:rows[dimension]});
  });
  assert.deepEqual(await google.discover('gsc','access'),[{id:'sc-domain:example.test',name:'sc-domain:example.test'}]);
  const report=await google.report('gsc','access','sc-domain:example.test',{start:'2026-11-01',end:'2026-11-07'});
  assert.equal(report.source,'gsc');
  assert.equal(report.totals.clicks,54);
  assert.equal(report.queries[0].clicks,3);
  assert.equal(report.points[0].keys[0],'2026-11-02');
  assert.deepEqual(new Set(seen),new Set(['total','date','query','page']));
});

test('scheduled reporting claims eligible agency and client properties and preserves snapshots on retries',async t=>{
  const calls=[];
  let fail=false;
  const google={
    async refresh(token) { assert.ok(['agency-refresh','workspace-refresh'].includes(token)); return {access_token:'access'}; },
    async report(provider,access,property,range) {
      calls.push({provider,property,range});
      assert.equal(access,'access');
      if (fail) throw new HttpError(502,'google_quota','Google quota reached');
      return {range,timezone:provider==='ga4'?'Australia/Brisbane':'America/Los_Angeles',
        points:[provider==='ga4'?{date:range.end,sessions:12}:{keys:[range.end],clicks:3}]};
    }
  };
  const {pg,call}=await fixture(t,{google});
  const cipher=vault(env.GOOGLE_TOKEN_KEY);
  await pg.query('insert into quack.agency_google_grant(encrypted_refresh) values($1)',[cipher.encrypt('agency-refresh','agency','shared')]);
  await pg.query(`insert into quack.connections(org_id,provider,status,external_id,agency_grant,encrypted_refresh)
    values($1,'ga4','connected','properties/200',true,null),($2,'gsc','connected','sc-domain:b.example',null,$3),
    ($2,'ga4','select_property',null,null,null)`,[ids.a,ids.b,cipher.encrypt('workspace-refresh',ids.b,'gsc')]);
  const schedule=()=>runGoogleSchedule(env,pgPool(pg),google);
  assert.equal((await schedule()).saved,2);
  assert.equal((await schedule()).saved,2);
  assert.equal((await schedule()).status,'idle');
  assert.equal(calls.length,4);
  const current=calls.find(row=>row.provider==='ga4').range;
  const reportPath='/api/orgs/'+ids.a+'/reports?'+new URLSearchParams(current);
  const read=await call('GET',reportPath,'alice');
  assert.equal(read.json().reports[0].dataThrough,current.end);
  assert.equal((await call('GET',reportPath,'bob')).statusCode,403);
  assert.equal((await call('GET','/api/agency/google-sync-failures','alice')).statusCode,403);
  await pg.query("update quack.connections set auto_sync_due_at=now() where org_id=$1 and provider='ga4'",[ids.a]);
  assert.equal((await schedule()).status,'cached');
  assert.equal(calls.length,4);
  await pg.query("update quack.connections set auto_sync_due_at=now() where org_id=$1 and provider='ga4'",[ids.a]);
  await pg.query("update quack.reporting_snapshots set fetched_at=now()-interval '1 hour' where org_id=$1",[ids.a]);
  fail=true;
  assert.equal((await schedule()).errorCode,'google_quota');
  assert.equal((await call('GET',reportPath,'alice')).json().reports[0].payload.points[0].sessions,12);
  const issues=(await call('GET','/api/agency/google-sync-failures','agency')).json();
  assert.deepEqual(issues.map(row=>[row.orgId,row.provider,row.errorCode]),[[ids.a,'ga4','google_quota']]);
  assert.ok(Date.parse(issues[0].nextSyncAt)>Date.parse(issues[0].lastAttemptAt));
});

test('Realtime shares a scoped cache, retains the last count during errors and resets when a property changes',async t=>{
  let calls=0,fail=false;
  const google={async refresh() { return {access_token:'access'}; },async realtime() {
    calls++;
    if (fail) throw new HttpError(502,'google_access','Google access denied');
    return calls===1?0:7;
  }};
  const {pg,call}=await fixture(t,{google});
  const key=vault(env.GOOGLE_TOKEN_KEY);
  await pg.query(`insert into quack.connections(org_id,provider,status,external_id,encrypted_refresh)
    values($1,'ga4','connected','properties/999',$2)`,[ids.a,key.encrypt('workspace-refresh',ids.a,'ga4')]);
  const path='/api/orgs/'+ids.a+'/google/ga4/realtime';
  const reading=(await call('GET',path,'alice')).json();
  assert.equal(reading.activeUsers,0);
  assert.equal(reading.status,'live');
  assert.equal((await call('GET',path,'viewer')).json().fetchedAt,reading.fetchedAt);
  assert.equal((await call('GET',path,'bob')).statusCode,403);
  assert.equal(calls,1);
  await pg.query('update quack.google_realtime set next_attempt_at=now() where org_id=$1',[ids.a]);
  fail=true;
  const stale=(await call('GET',path,'alice')).json();
  assert.equal(stale.status,'stale');
  assert.equal(stale.activeUsers,0);
  assert.equal(stale.errorCode,'google_access');
  assert.equal((await call('GET',path,'alice')).json().fetchedAt,reading.fetchedAt);
  assert.equal(calls,2);
  await pg.query("update quack.connections set external_id='properties/998' where org_id=$1",[ids.a]);
  fail=false;
  assert.equal((await call('GET',path,'alice')).json().activeUsers,7);
});

const invitationEmail={key:'mock-resend-key',from:'portal@example.test'};
function interceptInvitationEmail(t) {
  const emails=[];
  let status=200, failure;
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    assert.equal(input,'https://api.resend.com/emails');
    assert.equal(init.redirect,'manual');
    assert.equal(init.headers.Authorization,'Bearer '+invitationEmail.key);
    assert.match(init.headers['Idempotency-Key'],/^quack-invite\/[a-f0-9]{64}$/);
    const email=JSON.parse(init.body);
    const url=new URL(email.text.match(/https?:\/\/\S+/)[0]);
    const [id,token]=url.hash.slice(8).split('.');
    emails.push({email,url,link:{id,token}});
    return Response.json(status===200?{id:'10000000-0000-4000-8000-000000000098'}:(failure??{}),{status});
  });
  return {emails,failWith(value,body) { status=value; failure=body; }};
}

test('invitation lifecycle, delivery failures, expiry, revocation and existing-account security',async t=>{
  const mail=interceptInvitationEmail(t);
  const {pg,call}=await fixture(t,{invitationEmail,identity:{
    async createInvitedUser() { assert.fail('Existing accounts must never be created or reset'); }
  }});
  const draft=(await call('POST','/api/agency/organisations','agency',{name:'Isolated draft',kind:'trade',domain:'https://draft.example'})).json().id;
  const base='/api/orgs/'+draft;
  const path=base+'/invitations';
  const state=async()=> (await call('GET',path,'agency')).json();
  const invitation={name:'Alice <Example>',email:'alice@example.test',role:'admin'};
  const send=()=>call('POST',path+'/send','agency',invitation);
  const action=(id,action,actor='agency',pathOverride=path)=>call('POST',pathOverride+'/'+id+'/'+action,actor);
  const ready=actor=>call('POST',base+'/onboarding/ready',actor);
  assert.equal((await state()).state,'Draft');
  assert.equal((await ready('staff')).statusCode,403);
  assert.equal((await call('GET',base+'/workspace','alice')).statusCode,403);
  assert.equal((await send()).statusCode,409);
  assert.equal((await call('POST',path,'agency',{email:invitation.email,role:'admin'})).statusCode,409);
  assert.equal(mail.emails.length,0);
  assert.equal((await ready('agency')).json().state,'Ready');
  assert.equal(mail.emails.length,0);
  mail.failWith(429);
  const failed=(await send()).json();
  assert.equal(failed.delivery,'failed');
  assert.equal(failed.deliveryError,'rate_limited');
  assert.equal((await state()).state,'Ready');
  assert.equal((await call('POST','/api/invitations/inspect',null,mail.emails.at(-1).link)).statusCode,404);
  assert.equal((await action(failed.id,'resend')).statusCode,429);
  assert.equal((await action(failed.id,'revoke','alice')).statusCode,403);
  assert.equal((await action(failed.id,'revoke','agency','/api/orgs/'+ids.a+'/invitations')).statusCode,404);
  // Advance the persisted resend cooldown without delaying the suite.
  const cool=()=>pg.query("update quack.invitations set last_delivery_attempt_at=now()-interval '2 minutes' where id=$1",[failed.id]);
  await cool();
  mail.failWith(403,{name:'validation_error',message:'The secret-provider-example.invalid domain is not verified.'});
  assert.equal((await action(failed.id,'resend')).json().deliveryError,'sender_rejected');
  const deliveryView=await call('GET',path,'agency');
  assert.doesNotMatch(deliveryView.body,/secret-provider-example/);
  assert.ok(deliveryView.json().invitations[0].lastAttemptAt);
  const auditResult=(await pg.query("select changes from quack.audit_events where action='Invitation delivery failed' and target_id=$1 order by created_at desc limit 1",[failed.id])).rows[0];
  assert.deepEqual(auditResult.changes,{code:'sender_rejected',providerCode:'validation_error',providerStatus:403});
  await cool();
  mail.failWith(200);
  assert.equal((await action(failed.id,'resend')).json().delivery,'sent');
  const sent=mail.emails.at(-1);
  assert.equal(sent.url.origin,env.PORTAL_ORIGIN);
  assert.deepEqual(sent.email.to,[invitation.email]);
  assert.equal(sent.email.from,'Quack Studios <'+invitationEmail.from+'>');
  assert.equal(sent.email.subject,'Your Quack Studios client portal is ready');
  assert.match(sent.email.html,/audit-ready-paper\.jpg/);
  assert.ok(sent.email.html.includes('href="'+sent.url.href+'"'));
  assert.ok(sent.email.text.includes('Activate my portal: '+sent.url.href));
  assert.match(sent.email.html,/Alice &lt;Example&gt;/);
  assert.equal((await state()).state,'Invited');
  assert.equal((await call('GET',base+'/workspace','alice')).statusCode,403);
  const sentCount=mail.emails.length;
  await cool();
  assert.equal((await send()).json().error.code,'invitation_pending');
  assert.equal(mail.emails.length,sentCount);
  assert.equal((await call('POST','/api/invitations/inspect',null,mail.emails[0].link)).statusCode,404);
  assert.deepEqual((await call('POST','/api/invitations/inspect',null,sent.link)).json(),{needsPassword:false});
  assert.equal((await call('POST','/api/invitations/activate',null,{...sent.link,password:'Wrong route password'})).json().error.code,'invite_sign_in');
  assert.equal((await call('POST','/api/invitations/accept','bob',sent.link)).json().error.code,'invite_account_mismatch');
  await pg.query("update quack.invitations set expires_at=now()-interval '1 minute' where id=$1",[failed.id]);
  assert.equal((await state()).invitations[0].status,'Expired');
  assert.equal((await state()).state,'Ready');
  assert.equal((await call('POST','/api/invitations/accept','alice',sent.link)).statusCode,404);
  await cool();
  assert.equal((await action(failed.id,'resend')).json().delivery,'sent');
  assert.equal((await action(failed.id,'revoke')).statusCode,200);
  assert.equal((await state()).invitations[0].status,'Revoked');
  assert.equal((await call('POST','/api/invitations/accept','alice',mail.emails.at(-1).link)).statusCode,404);
  assert.equal((await send()).statusCode,429);
  await cool();
  assert.equal((await send()).json().delivery,'sent');
  const valid=mail.emails.at(-1).link;
  assert.equal((await call('POST','/api/invitations/accept','alice',valid,{'origin':'https://elsewhere.test'})).statusCode,403);
  assert.equal((await call('POST','/api/invitations/accept','alice',valid)).statusCode,200);
  assert.equal((await call('POST','/api/invitations/accept','alice',valid)).statusCode,404);
  assert.equal((await state()).state,'Active');
  assert.equal((await state()).invitations[0].status,'Accepted');
  assert.deepEqual((await call('GET','/api/me','alice')).json().organisations.map(item=>item.id).sort(),[ids.a,draft].sort());
  assert.equal((await call('GET',base+'/workspace','bob')).statusCode,403);
  assert.equal((await call('GET','/api/agency/google-sync-failures','alice')).statusCode,403);
  assert.equal((await call('POST',path+'/send','alice',{...invitation,role:'owner'})).statusCode,403);
  const memberships=await pg.query('select role from quack.memberships where org_id=$1 and user_id=$2',[draft,ids.alice]);
  assert.deepEqual(memberships.rows,[{role:'admin'}]);
  await assert.rejects(transaction(pgPool(pg),db=>db.query('select email from auth.users')),error=>error.code==='42501');
});

test('browser creates and activates an isolated invitation without a second sign-in', {skip:!process.env.PLAYWRIGHT_BROWSER},async t=>{
  const mail=interceptInvitationEmail(t);
  const recipient='new-client@example.test';
  const accountId='10000000-0000-4000-8000-000000000099';
  const password='A synthetic portal passphrase 37!';
  let creates=0;
  const {app,call}=await fixture(t,{local:true,invitationEmail,identity:{
    async createInvitedUser(email,chosen) {
      assert.equal(email,recipient);
      assert.equal(chosen,password);
      assert.equal(++creates,1);
      return accountId;
    },
    async signIn(email,chosen) {
      if (email===recipient&&creates===1&&chosen===password) return session('new-client');
      return email==='agency@example.test'&&chosen==='valid-password'?session('agency'):null;
    },
    async user(token) {
      const email=token==='agency'?'agency@example.test':token==='new-client'&&creates===1?recipient:null;
      return email?{email,id:token==='agency'?ids.agency:accountId}:null;
    }
  }});
  const origin=await app.listen({host:'127.0.0.1',port:4186});
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_BROWSER==='bundled'?undefined:process.env.PLAYWRIGHT_BROWSER});
  t.after(()=>browser.close());
  const agency=await browser.newPage();
  agency.setDefaultTimeout(7000);
  await agency.goto(origin);
  await agency.getByLabel('Email',{exact:true}).fill('agency@example.test');
  await agency.getByLabel('Password',{exact:true}).fill('valid-password');
  await agency.getByRole('button',{name:'Sign in',exact:true}).click();
  await agency.getByRole('link',{name:'Agency Admin'}).click();
  await agency.getByRole('button',{name:'Add workspace'}).first().click();
  await agency.getByLabel('Business name').fill('Synthetic client');
  await agency.getByLabel('Website URL').fill('https://synthetic.example');
  await agency.getByRole('button',{name:'Create workspace'}).click();
  await agency.getByText('Draft',{exact:true}).waitFor();
  assert.equal(mail.emails.length,0);
  assert.equal(await agency.getByRole('button',{name:'Mark ready',exact:true}).isVisible(),true);
  await agency.getByRole('link',{name:'Settings & Integrations'}).click();
  await agency.getByRole('button',{name:'Manage members',exact:true}).click();
  const dialog=agency.getByRole('dialog');
  await dialog.getByRole('button',{name:'Mark ready',exact:true}).click();
  await dialog.getByText(/Synthetic client .* Ready/).waitFor();
  assert.equal(mail.emails.length,0);
  await dialog.getByLabel('Client name').fill('New Client');
  await dialog.getByLabel('Email').fill(recipient);
  const delivery=agency.waitForResponse(response=>response.request().method()==='POST'&&response.url().endsWith('/invitations/send'));
  await dialog.getByRole('button',{name:'Send invitation'}).click();
  assert.equal((await (await delivery).json()).delivery,'sent');
  await dialog.getByText('Accepted by email provider',{exact:true}).waitFor();
  await agency.setViewportSize({width:390,height:844});
  assert.equal(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth+1),true);
  const client=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  client.setDefaultTimeout(7000);
  await client.goto(mail.emails[0].url.href);
  await client.getByRole('heading',{name:'Your client portal is ready'}).waitFor();
  assert.equal(new URL(client.url()).hash,'');
  await client.getByRole('button',{name:'Continue',exact:true}).click();
  await client.getByLabel('New password',{exact:true}).fill(password);
  await client.getByLabel('Confirm new password',{exact:true}).fill(password);
  await client.getByRole('button',{name:'Activate my portal'}).click();
  await client.getByRole('heading',{name:'Synthetic client',exact:true,level:1}).waitFor();
  assert.equal(await client.getByRole('link',{name:'Agency Admin',exact:true}).count(),0);
  const response=await client.request.get(origin+'/api/me');
  const me=await response.json();
  assert.equal(me.user.email,recipient);
  assert.deepEqual(me.organisations.map(item=>item.name),['Synthetic client']);
  assert.equal((await client.request.get(origin+'/api/orgs/'+ids.a+'/workspace')).status(),403);
  assert.equal((await client.request.get(origin+'/api/agency/google-sync-failures')).status(),403);
  const cookies=(await client.context().cookies()).filter(cookie=>/quack_(access|refresh)/.test(cookie.name));
  assert.equal(cookies.length,2);
  assert.ok(cookies.every(cookie=>cookie.httpOnly&&cookie.sameSite==='Strict'));
  assert.equal((await call('POST','/api/invitations/activate',null,{...mail.emails[0].link,password})).statusCode,404);
  assert.equal(creates,1);
});

test('browser workspace flow with controlled identities and PostgreSQL', {skip:!process.env.PLAYWRIGHT_BROWSER},async t=>{
  const google={
    async refresh() { return {access_token:'browser-test-access'}; },
    async discover() { return [{id:'properties/321',name:'Client A automated property'}]; },
    async inspectGA4() { return {name:'properties/321',streams:[{type:'WEB_DATA_STREAM',webStreamData:{defaultUri:'https://a.example'}}]}; }
  };
  const {app,ingest,call,pg}=await fixture(t,{local:true,google});
  await pg.query('insert into quack.agency_google_grant(encrypted_refresh) values($1)',
    [vault(env.agencyGoogle.key).encrypt('browser-test-refresh','agency','shared')]);
  await app.listen({host:'127.0.0.1',port:4186});
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_BROWSER==='bundled'?undefined:process.env.PLAYWRIGHT_BROWSER,headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(7000);
  await page.goto('http://127.0.0.1:4186/');
  await page.getByLabel('Email',{exact:true}).fill('agency@example.test');
  await page.getByLabel('Password',{exact:true}).fill('valid-password');
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await page.getByRole('heading',{name:'Organisation A',exact:true}).waitFor();
  await page.getByLabel('Switch organisation').selectOption(ids.b);
  await page.getByRole('heading',{name:'Organisation B',exact:true}).waitFor();
  await page.getByLabel('Switch organisation').selectOption(ids.a);
  await page.getByRole('heading',{name:'Organisation A',exact:true}).waitFor();
  const delivery=await ingest(ids.siteA);
  assert.equal(delivery.statusCode,201,delivery.body);
  await page.getByRole('link',{name:'Enquiries',exact:true}).click();
  await page.getByRole('button',{name:/Test Enquiry/}).click();
  const leadDialog=page.getByRole('dialog');
  await leadDialog.getByText('Repair & Co',{exact:true}).waitFor();
  await leadDialog.locator('select[name="status"]').selectOption('Contacted');
  await leadDialog.getByLabel('Add a note').fill('Followed up today.');
  const savedResponse=page.waitForResponse(response=>response.request().method()==='PATCH'&&response.url().includes('/enquiries/'));
  await page.getByRole('button',{name:'Save enquiry'}).click();
  const saved=await savedResponse;
  assert.equal(saved.status(),200,await saved.text());
  assert.equal(saved.request().postDataJSON().status,'Contacted');
  assert.equal((await saved.json()).status,'Contacted');
  await page.getByRole('cell',{name:'Contacted',exact:true}).waitFor();
  const lead=await call('GET','/api/orgs/'+ids.a+'/enquiries/'+delivery.json().id,'agency');
  assert.deepEqual(lead.json().notes,['Followed up today.']);
  await page.getByRole('link',{name:'Projects & Requests',exact:true}).click();
  await page.getByRole('button',{name:'New request'}).click();
  await page.getByLabel('Subject').fill('Site maintenance');
  await page.getByLabel('Details').fill('Please review our opening hours.');
  await page.getByRole('button',{name:'Create request'}).click();
  await page.getByRole('button',{name:/Site maintenance/}).waitFor();
  await page.getByRole('link',{name:'My Services'}).click();
  await page.getByRole('button',{name:'Enquire about Website Care',exact:true}).click();
  await page.getByLabel('Details').fill('Please get in touch.');
  await page.getByRole('button',{name:'Create request'}).click();
  await page.getByRole('button',{name:/Website Care/}).waitFor();
  await page.getByRole('link',{name:'Settings & Integrations'}).click();
  await page.getByRole('heading',{name:'Google Analytics 4'}).waitFor();
  assert.ok(await page.getByText('Disconnected',{exact:true}).count()>0);
  await page.getByRole('link',{name:'Agency Admin',exact:true}).click();
  await page.getByRole('heading',{name:'Client onboarding',exact:true}).waitFor();
  await page.getByRole('button',{name:'Manage Google Analytics 4',exact:true}).click();
  await page.getByRole('button',{name:'Choose authorised property',exact:true}).click();
  const picker=page.getByRole('dialog');
  await picker.locator('select[name="property"]').selectOption('properties/321');
  await picker.getByRole('button',{name:'Assign to workspace',exact:true}).click();
  await page.getByText('Google Analytics 4 · Linked',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Configure website forms',exact:true}).click();
  await page.getByRole('button',{name:'Send signed test',exact:true}).click();
  await page.getByRole('button',{name:'Run delivery test',exact:true}).click();
  await page.getByText('Signed delivery test passed',{exact:true}).waitFor();
  const capture=process.env.QUACK_TEST_CAPTURE_DIR;
  if (capture) await page.locator('.onboarding-panel').screenshot({path:join(capture,'quack-agency-desktop.png'),animations:'disabled'});
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('heading',{name:'Client onboarding',exact:true}).scrollIntoViewIfNeeded();
  if (capture) await page.locator('.onboarding-panel').screenshot({path:join(capture,'quack-agency-mobile.png'),animations:'disabled'});
  await page.setViewportSize({width:1280,height:720});
  await page.getByRole('button',{name:'Sign out'}).click();
  await page.getByRole('heading',{name:'Sign in',exact:true}).waitFor();
  await page.goto('http://127.0.0.1:4186/#admin');
  await page.getByRole('heading',{name:'Sign in',exact:true}).waitFor();
  assert.deepEqual(errors,[]);
});

test('demo opens the original screens and keeps its local enquiry edits',{skip:!process.env.PLAYWRIGHT_BROWSER},async t=>{
  const child=spawn(process.execPath,[fileURLToPath(new URL('../scripts/serve.mjs',import.meta.url))],{
    env:{...process.env,PORT:'4187'},stdio:['ignore','pipe','pipe'],windowsHide:true
  });
  t.after(()=>{ child.kill(); });
  const [startup]=await once(child.stdout,'data');
  assert.match(String(startup),/4187/);
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_BROWSER==='bundled'?undefined:process.env.PLAYWRIGHT_BROWSER,headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(7000);
  await page.goto('http://127.0.0.1:4187/');
  await page.getByRole('heading',{name:'Northline Plumbing',exact:true}).waitFor();
  for (const [link,heading] of [['Website Analytics','Website Analytics'],['Action Centre','Action Centre'],
    ['Projects & Requests','Projects & Requests'],['My Services','My Services'],['Settings & Integrations','Settings & Integrations'],
    ['Agency Admin','Agency Admin'],['Enquiries','Website Enquiries']]) {
    await page.getByRole('navigation').getByRole('link',{name:link}).click();
    await page.getByRole('heading',{name:heading,exact:true,level:1}).waitFor();
  }
  await page.locator('.lead-table .table-link').first().click();
  const lead=page.getByRole('dialog');
  await lead.getByLabel('Add a note').fill('Browser-local demo note.');
  await lead.getByRole('button',{name:'Save enquiry'}).click();
  await page.reload();
  await page.locator('.lead-table .table-link').first().click();
  await page.getByText('Browser-local demo note.',{exact:true}).waitFor();
  assert.deepEqual(errors,[]);
});

test('AI interpretation uses verified aggregate evidence, bounded usage and a rules fallback',async t=>{
  let calls=0;
  const interpreter=openAIInterpreter('mock-key','mock-model',async (url,options)=>{
    calls++;
    assert.equal(url,'https://api.openai.com/v1/responses');
    const body=JSON.parse(options.body);
    assert.equal(body.store,false);
    assert.equal(body.max_output_tokens,160);
    assert.deepEqual(JSON.parse(body.input),{insight:'backlog',evidence:{count:3,total:3}});
    assert.ok(!body.input.includes('person@example.test'));
    return Response.json({status:'completed',usage:{input_tokens:100,output_tokens:15},
      output:[{content:[{type:'output_text',text:'{"action":"assign_follow_up"}'}]}]});
  });
  const {call,ingest,pg,body}=await fixture(t,{interpreter});
  const day=Date.parse('2025-11-21T03:00:00Z');
  for (let index=0;index<3;index++) {
    const delivery=await ingest(ids.siteA,{...body,submissionId:'old-'+index,submittedAt:new Date(day).toISOString()});
    assert.equal(delivery.statusCode,201,delivery.body);
  }
  const range={start:'2025-11-01',end:'2025-11-25'},base='/api/orgs/'+ids.a;
  const reports=(await call('GET',base+'/reports?'+new URLSearchParams(range),'viewer')).json().enquiries;
  assert.equal(reports.source,'portal_enquiries');
  assert.deepEqual(reports.points,[{date:'2025-11-21',enquiries:3,qualified:3}]);
  const path=base+'/insights/backlog/interpret';
  assert.equal((await call('POST',path,'viewer',range)).statusCode,403);
  assert.equal((await call('POST',path,'bob',range)).statusCode,403);
  const result=await call('POST',path,'alice',range);
  assert.equal(result.statusCode,200,result.body);
  assert.equal(result.json().mode,'ai');
  assert.deepEqual((await call('POST',path,'alice',range)).json(),result.json());
  assert.equal((await call('POST',path,'alice',{...range,end:'2025-11-26'})).json().mode,'rules');
  assert.equal(calls,1);
  assert.deepEqual((await pg.query('select input_tokens,output_tokens,status from quack.ai_runs')).rows,
    [{input_tokens:100,output_tokens:15,status:'success'}]);
});

test('audit metric thresholds separate zero, unavailable and device-specific results', () => {
  assert.deepEqual([null,0,.49,.5,.89,.9,1,90].map(value=>lighthouseScore(value).tone),
    ['neutral','priority','priority','opportunity','opportunity','good','good','neutral']);
  assert.equal(lighthouseScore(.64).value,'64/100');
  assert.equal(indexScore(0),'0/100');
  assert.equal(labValue('lcp_ms',2500,'mobile').tone,'good');
  assert.equal(labValue('lcp_ms',4001,'mobile').tone,'priority');
  assert.equal(labValue('fcp_ms',1801,'desktop').tone,'opportunity');
  assert.equal(labValue('cls',.25,'mobile').tone,'opportunity');
  assert.equal(labValue('tbt_ms',200,'mobile').tone,'good');
  assert.equal(labValue('tbt_ms',200,'desktop').tone,'opportunity');
  assert.equal(labValue('tbt_ms',351,'desktop').tone,'priority');
  assert.deepEqual(referringDomains({domains:[]}),[]);
  assert.equal(referringDomains({domains:['one.test']}).length,1);
  assert.equal(referringDomains({domains:['one.test','two.test']}).length,2);
  assert.equal(referringDomains({backlink_records:[
    {source_domain:'low.test',quality_rating:'Low',link_count:10},
    {source_domain:'high.test',quality_rating:'High',link_count:1}
  ]})[0].source_domain,'high.test');
});

test('website audit delivery, approval and screenshots remain private, immutable and revision scoped', async t => {
  const auditKey = '7c'.repeat(32);
  const browserPath = process.env.PLAYWRIGHT_BROWSER;
  const screenshots=process.env.QUACK_REFINEMENT_SHOTS;
  const desktopFixture=screenshots?await readFile(screenshots+'/fixture-desktop.png'):null;
  const mobileFixture=screenshots?await readFile(screenshots+'/fixture-mobile.png'):null;
  const { app, call, pg } = await fixture(t, { auditKey, local: Boolean(browserPath) });
  const id = '40000000-0000-4000-8000-000000000001';
  const ingest = '/api/orgs/' + ids.a + '/audit-ingest/' + ids.siteA + '/' + id;
  const draft = '/api/orgs/' + ids.a + '/audit-review/' + id;
  const approved = '/api/orgs/' + ids.a + '/audits/' + id;
  const origins = { origin: 'https://unrelated.example' };
  const deliver = (payload, authorization = 'Bearer ' + auditKey) => app.inject({
    method: 'POST', url: ingest, payload, headers: { authorization }
  });
  const timestamp = '2026-11-23T02:10:00Z';
  const url = 'https://a.example/';
  const imageBytes = desktopFixture?.toString('base64') ?? 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
  const sha256 = createHash('sha256').update(Buffer.from(imageBytes,'base64')).digest('hex');
  const unavailable = { url, measured_at:timestamp, status:'unavailable', performance:null, accessibility:null,
    best_practices:null, seo:null, lcp_ms:null, fcp_ms:null, tbt_ms:null, cls:null };
  const report = {
    audit_id:id, report_version:'quack-audit-v1', methodology:'V4', audit_date:'2026-11-23',
    client_name:'Organisation A', website_url:url,
    scope:{ service_distinct:false, contact_distinct:false, context:{ business:'Trade', offer:'Repairs',
      audience:'Residents', stage:'Exploring', goal:'Qualified enquiries', positioning:'Local', source:'supplied' } },
    strategy:{ executive_summary:'The homepage shows the business name.', strength:'Business identity', opportunity:'Explain the service scope.',
      rubric:Object.fromEntries(criteria.map(category => [category.key,
        Object.fromEntries(category.checks.map(([key]) => [key, {score:null,evidence:'Insufficient evidence.',evidence_ids:[]}]))])),
      screenshot_reviews:{ desktop:{ url, observation:'A logo is visible in the captured section.', significance:'It helps visitors identify the business.',
        action:'Test whether visitors can identify the service from the first viewport.', evidence_ids:['capture'], findings:[{
          id:'logo', label:'Identity', target_type:'element', domain:'Design', evidence_ids:['capture'],
          observation:'The logo occupies the first view.', significance:'It communicates the identity.',
          recommendation:'Keep the identity and test the clarity of service wording beneath it.', rationale:'This preserves recognition.',
          validation:'Ask visitors what service is offered.', priority:'Next', effort:'Low', limitation:'Desktop viewport only.'
        }] }}, reviewed_annotations:[], roadmap:[], limitations:['Only the desktop first viewport was captured.'] },
    consultant_insights:[], marketing:{ rewrites:[], journey:null },
    measured_evidence:{ mobile:unavailable, desktop:unavailable, offpage:{ url, measured_at:timestamp, status:'unavailable',
      coverage:'Provider data unavailable.', http_status:null,total_links:null,referring_domains:null,authority_score:null,spam_score:null,domains:[] } },
    images:{ desktop:{ sha256, width:desktopFixture?.readUInt32BE(16) ?? 1, height:desktopFixture?.readUInt32BE(20) ?? 1, url, final_url:url, captured_at:timestamp, viewport_width:1,viewport_height:1,dpr:1,http_status:200 } },
    evidence:[{ id:'capture',kind:'V',label:'Desktop first viewport',image_id:'desktop',visible_text:['Private extracted source marker'] }]
  };
  const payload = { status:'draft', report, image_bytes:{ desktop:imageBytes } };
  assert.equal((await deliver(payload,'Bearer ' + '1a'.repeat(32))).statusCode,403);
  const failed = { status:'failed',failure_stage:'Gemini' };
  assert.equal((await deliver(failed)).statusCode,201);
  assert.equal((await deliver(failed)).statusCode,200);
  assert.equal((await call('GET',draft,'staff')).json().stage,'Gemini');
  assert.equal((await call('GET',approved,'alice')).statusCode,404);
  const bad = structuredClone(payload);
  bad.report.strategy.rubric.copy.voice = {score:3,evidence:'Invalid text',evidence_ids:['capture'],quotes:[{evidence_id:'capture',text:'fabricated quote'}]};
  assert.equal((await deliver(bad)).statusCode,422);
  const padded = structuredClone(payload);
  Object.assign(padded.report.measured_evidence.offpage,{status:'available',http_status:200,
    backlink_records:[{source_domain:'actual.example',link_count:1,harmonic_rank:1,quality_rating:'Low',
      is_suspicious:false,is_toxic:false},{source_domain:null,link_count:null,harmonic_rank:null,quality_rating:null,
      is_suspicious:null,is_toxic:null}]});
  const paddedResult=await deliver(padded);
  assert.equal(paddedResult.statusCode,400);
  assert.match(paddedResult.body,/backlink_records\.1\.source_domain/);
  const wrongImage = structuredClone(payload);
  wrongImage.report.images.desktop.width = 2;
  assert.equal((await deliver(wrongImage)).statusCode,422);
  const delivered = await deliver(payload);
  assert.equal(delivered.statusCode,201,delivered.body);
  assert.equal((await deliver(payload)).statusCode,200);
  assert.equal((await deliver(failed)).statusCode,409);
  assert.equal((await call('GET',draft)).statusCode,401);
  assert.equal((await call('GET',draft,'alice')).statusCode,403);
  assert.equal((await call('GET',draft + '/preview','alice')).statusCode,403);
  assert.equal((await call('GET',approved,'bob')).statusCode,403);
  const queue = await call('GET','/api/orgs/' + ids.a + '/audits','alice');
  assert.deepEqual(queue.json().audits,[]);
  const before = await call('GET',draft,'staff');
  assert.equal(before.statusCode,200,before.body);
  assert.match(before.body,/Private extracted source marker/);
  const preview = await call('GET',draft + '/preview','staff');
  assert.doesNotMatch(preview.body,/Private extracted source marker/);
  const imageUrl = before.json().report.images.desktop.src;
  assert.equal((await call('GET',imageUrl,'alice')).statusCode,403);
  const image = await call('GET',imageUrl,'staff');
  assert.equal(image.statusCode,200,image.body);
  assert.equal(image.headers['content-type'],'image/png');
  assert.equal(image.headers['cache-control'],'private, no-store');
  const patch = { revision:1, strategy:before.json().report.strategy, consultant_insights:[], marketing:report.marketing };
  patch.strategy.reviewed_annotations.push({image_id:'desktop',finding_id:'logo',image_hash:sha256,
    verification:'verified',x0:10,y0:10,x1:450,y1:500});
  assert.equal((await call('PATCH',draft,'staff',patch,origins)).statusCode,403);
  const invalidBox = structuredClone(patch);
  invalidBox.strategy.reviewed_annotations[0].image_hash = '0'.repeat(64);
  assert.equal((await call('PATCH',draft,'staff',invalidBox)).statusCode,422);
  patch.client_name = 'Reviewed Organisation A';
  patch.strategy.overall_assessment = 'Reviewed against the complete source packet.';
  const manual = {id:'reviewer-note',kind:'manual',label:'Reviewer website check',evidence_type:'copy',
    url, observation:'The reviewer confirmed the source wording.',quotation:'Original service wording'};
  const manualVisual = {id:'reviewer-visual',kind:'manual',label:'Reviewer visual check',evidence_type:'visual',
    url,secondary_url:'https://a.example/services',observation:'Reviewed the mobile layout and service page.'};
  patch.manual_evidence = [manual,manualVisual];
  const categoryGrades=[[2,3,3,3],[3,3,3,4],[4,4,3,3],[1,2,3,4],[2,3,4,4]];
  for (const [group,category] of criteria.entries()) for (const [index,[key]] of category.checks.entries()) {
    patch.strategy.rubric[category.key][key] = {score:categoryGrades[group][index],evidence:'Reviewer justification for '+key,
      observation:'Additional context',evidence_ids:['reviewer-note','reviewer-visual'],
      quotes:category.key==='copy'?[{evidence_id:manual.id,text:manual.quotation}]:[]};
  }
  for (let i=1;i<5;i++) patch.strategy.reviewed_annotations.push({
    ...patch.strategy.reviewed_annotations[0],id:'box-'+i,x0:10+i
  });
  patch.measured_evidence = structuredClone(report.measured_evidence);
  patch.measured_evidence.mobile = {...unavailable,status:'available',performance:.91,tbt_ms:200};
  patch.measured_evidence.offpage = {...patch.measured_evidence.offpage,status:'available',http_status:200,total_links:45,
    referring_domains:8,spam_score:0,backlink_records:Array.from({length:8},(_,i)=>({
      source_domain:'source-'+i+'.example',link_count:8-i,pagerank_rank:10+i,quality_rating:'High'
    }))};
  patch.correction_details = ['mobile','offpage'].map(section=>({section,reason:'Verified in the source records',source_url:url}));
  const noCorrection = {...patch,correction_details:[]};
  assert.equal((await call('PATCH',draft,'staff',noCorrection)).statusCode,422);
  const saved = await call('PATCH',draft,'staff',patch);
  assert.equal(saved.statusCode,200,saved.body);
  assert.equal(saved.json().revision,2);
  const reloaded = (await call('GET',draft,'staff')).json();
  assert.equal(reloaded.sourceEvidence.find(source=>source.id===manual.id).reviewer,ids.staff);
  assert.equal(reloaded.report.strategy.reviewed_annotations.length,5);
  assert.equal(reloaded.report.strategy.overall_assessment,patch.strategy.overall_assessment);
  assert.equal(reloaded.measuredEvidence.offpage.backlink_records.length,8);
  assert.equal(scoreReport(reloaded.report).count,20);
  assert.equal(scoreReport(reloaded.report).weight,100);
  const history = (await call('GET',draft+'/history?revision=1','staff')).json();
  assert.equal(history.payload.measured_evidence.mobile.performance,null);
  assert.equal((await call('GET',draft+'/history?revision=1','viewer')).statusCode,403);
  assert.equal((await call('PATCH',draft,'agency',patch)).statusCode,409);
  assert.equal((await call('GET',imageUrl,'staff')).statusCode,404);
  const attest = { revision:2,evidenceChecked:true,recommendationsChecked:true,previewChecked:true };
  assert.equal((await call('POST',draft + '/approve','staff',{revision:2})).statusCode,400);
  assert.equal((await call('POST',draft + '/approve','staff',{...attest,revision:1})).statusCode,409);
  assert.equal((await call('POST',draft + '/approve','alice',attest)).statusCode,403);
  const decision = await call('POST',draft + '/approve','staff',attest);
  assert.equal(decision.statusCode,200,decision.body);
  assert.equal((await call('POST',draft + '/approve','staff',attest)).statusCode,200);
  assert.equal((await call('PATCH',draft,'staff',{...patch,revision:2})).statusCode,409);
  const visible = await call('GET',approved,'viewer');
  assert.equal(visible.statusCode,200,visible.body);
  assert.equal(visible.headers['x-robots-tag'],'noindex, nofollow, noarchive');
  assert.doesNotMatch(visible.body,/Private extracted source marker/);
  assert.equal(visible.json().report.strategy.reviewed_annotations[0].x1,450);
  assert.equal((await call('GET',visible.json().report.images.desktop.src,'viewer')).statusCode,200);
  assert.equal((await call('GET',visible.json().report.images.desktop.src,'bob')).statusCode,403);
  assert.equal((await call('GET',visible.json().report.images.desktop.src)).statusCode,401);
  const shareManager = draft + '/shares';
  assert.equal((await call('POST',shareManager,'alice',{days:7})).statusCode,403);
  assert.equal((await call('POST',shareManager,'staff',{days:31})).statusCode,400);
  const issued = await call('POST',shareManager,'staff',{days:7});
  assert.equal(issued.statusCode,201);
  const share = issued.json();
  const address = new URL(share.url);
  const publicPath = '/api/audit-shares/' + share.id;
  assert.equal(address.pathname,'/audit/shared/' + share.id);
  assert.equal(address.hash.length,44);
  assert.equal(share.revision,2);
  const listed = (await call('GET',shareManager,'staff')).json().shares;
  assert.equal(listed.length,1);
  assert.equal(listed[0].url,undefined);
  assert.equal(listed[0].token_digest,undefined);
  assert.equal((await call('GET',publicPath)).statusCode,404);
  const exchange = () => call('POST',publicPath+'/session',null,undefined,{authorization:'Bearer '+address.hash.slice(1)});
  const authorised = await exchange();
  assert.equal(authorised.statusCode,204);
  const credentials = {cookie:authorised.cookies[0].name+'='+authorised.cookies[0].value};
  assert.equal(authorised.cookies[0].path,publicPath);
  assert.equal(authorised.cookies[0].httpOnly,true);
  assert.equal(authorised.cookies[0].sameSite,'Strict');
  const publicReport = await call('GET',publicPath,null,undefined,credentials);
  assert.equal(publicReport.statusCode,200);
  assert.equal(publicReport.headers['x-robots-tag'],'noindex, nofollow, noarchive');
  assert.equal(publicReport.json().report.audit_id,undefined);
  assert.doesNotMatch(publicReport.body,/Private extracted source marker/);
  assert.doesNotMatch(publicReport.body,new RegExp(ids.a));
  assert.doesNotMatch(publicReport.body,/source-[3-7]\.example|reviewer confirmed the source wording/);
  assert.equal(publicReport.json().report.measured_evidence.offpage.locked_count,5);
  assert.equal(publicReport.json().report.measured_evidence.offpage.backlink_records.length,3);
  const pro = {revision:2,name:'Prospect Test',email:'prospect@example.test',objectives:'Improve conversions',
    focusAreas:'Backlinks',source:'backlinks',consent:true};
  assert.equal((await call('POST',publicPath+'/pro-request',null,pro)).statusCode,404);
  assert.equal((await call('POST',publicPath+'/pro-request',null,pro,{...credentials,...origins})).statusCode,403);
  assert.equal((await call('POST',publicPath+'/pro-request',null,{...pro,revision:1},credentials)).statusCode,404);
  const enquiry = await call('POST',publicPath+'/pro-request',null,pro,credentials);
  assert.equal(enquiry.statusCode,200,enquiry.body);
  assert.equal((await call('POST',publicPath+'/pro-request',null,{...pro,email:pro.email.toUpperCase()},credentials)).statusCode,200);
  assert.equal((await call('GET','/api/agency/audit-pro-requests','viewer')).statusCode,403);
  const {requests} = (await call('GET','/api/agency/audit-pro-requests','staff')).json();
  assert.equal(requests.length,1);
  assert.equal(requests[0].audit_id,id);
  const enquiryPath='/api/agency/audit-pro-requests/'+requests[0].id;
  const management={status:'contacted',notes:'Private agency note',updatedAt:requests[0].updated_at};
  assert.equal((await call('PATCH',enquiryPath,'staff',management)).statusCode,200);
  assert.equal((await call('PATCH',enquiryPath,'staff',management)).statusCode,409);
  assert.equal((await call('POST',draft+'/reopen','staff',{revision:2})).statusCode,200);
  assert.equal((await call('POST',draft+'/approve','staff',{...attest,revision:3})).statusCode,200);
  assert.equal((await call('GET',approved,'viewer')).json().revision,3);
  assert.equal((await call('GET',publicPath,null,undefined,credentials)).json().revision,2);
  const sharedImage = publicReport.json().report.images.desktop.src;
  assert.equal((await call('GET',sharedImage)).statusCode,404);
  assert.equal((await call('GET',sharedImage,null,undefined,credentials)).statusCode,200);
  assert.equal((await call('GET',sharedImage.replace('revision=2','revision=1'),null,undefined,credentials)).statusCode,404);
  await pg.query("update quack.website_audit_shares set created_at=now()-interval '2 days',expires_at=now()-interval '1 day' where id=$1",[share.id]);
  assert.equal((await exchange()).statusCode,404);
  assert.equal((await call('POST',publicPath+'/pro-request',null,pro,credentials)).statusCode,404);
  assert.equal((await call('GET',sharedImage,null,undefined,credentials)).statusCode,404);
  assert.equal((await call('DELETE',shareManager+'/'+share.id,'staff')).statusCode,204);
  assert.ok((await call('GET',shareManager,'staff')).json().shares[0].revoked_at);
  await assert.rejects(transaction({connect:async () => ({
    query:pg.query.bind(pg),release() {}
  })}, async db => db.query('update quack.website_audit_snapshots set revision=5')), /permission denied/);
  const prospectId = '40000000-0000-4000-8000-000000000003';
  const prospectIntake = '/api/orgs/'+prospectAuditOrg+'/audit-ingest/'+prospectAuditSite+'/'+prospectId;
  const prospectReview = '/api/orgs/'+prospectAuditOrg+'/audit-review/'+prospectId;
  const intakePayload = {...payload,report:{...report,audit_id:prospectId,website_url:'https://prospect.example/'}};
  const intakeHeaders = {authorization:'Bearer '+auditKey};
  assert.equal((await app.inject({method:'POST',url:ingest.replace(id,prospectId),payload:intakePayload,headers:intakeHeaders})).statusCode,422);
  assert.equal((await app.inject({method:'POST',url:prospectIntake,payload:intakePayload,headers:intakeHeaders})).statusCode,201);
  assert.equal((await app.inject({method:'POST',url:prospectIntake,payload:intakePayload,headers:intakeHeaders})).statusCode,200);
  assert.equal((await call('GET','/api/orgs/'+prospectAuditOrg.toUpperCase()+'/workspace','agency')).statusCode,404);
  assert.equal((await call('GET','/api/me','agency')).json().organisations.some(org=>org.id===prospectAuditOrg),false);
  assert.equal((await call('GET','/api/agency/audits','alice')).statusCode,403);
  assert.equal((await call('GET','/api/agency/audits?status=draft','staff')).json().audits.some(item=>item.id===prospectId),true);
  const association = prospectReview+'/workspace-link';
  assert.equal((await call('POST',association,'agency',{workspaceId:ids.a})).statusCode,404);
  assert.equal((await call('POST',prospectReview+'/approve','staff',{...attest,revision:1})).statusCode,200);
  assert.equal((await call('GET','/api/orgs/'+prospectAuditOrg+'/audits/'+prospectId,'alice')).statusCode,403);
  assert.equal((await call('POST',association,'staff',{workspaceId:ids.a})).statusCode,403);
  assert.equal((await call('POST',association,'agency',{workspaceId:prospectAuditOrg})).statusCode,404);
  assert.equal((await call('GET','/api/orgs/'+ids.a+'/audits','alice')).json().audits.some(item=>item.linked),false);
  const attached = await call('POST',association,'agency',{workspaceId:ids.a});
  assert.equal(attached.statusCode,201,attached.body);
  const alias = attached.json().id;
  assert.equal((await call('POST',association,'agency',{workspaceId:ids.b})).statusCode,409);
  const listedLinked = (await call('GET','/api/orgs/'+ids.a+'/audits','viewer')).json().audits;
  assert.equal(listedLinked.some(item=>item.id===alias && item.linked),true);
  const linked = '/api/orgs/'+ids.a+'/audits/linked/'+alias;
  assert.equal((await call('GET',linked)).statusCode,401);
  assert.equal((await call('GET',linked,'bob')).statusCode,403);
  assert.equal((await call('GET',linked.replace(ids.a,ids.b),'bob')).statusCode,404);
  const clientCopy = await call('GET',linked,'viewer');
  assert.equal(clientCopy.statusCode,200,clientCopy.body);
  assert.equal(clientCopy.json().report.audit_id,undefined);
  assert.doesNotMatch(clientCopy.body,/Private extracted source marker/);
  const linkedImage = clientCopy.json().report.images.desktop.src;
  assert.equal((await call('GET',linkedImage,'viewer')).statusCode,200);
  assert.equal((await call('GET',linkedImage.replace('revision=1','revision=2'),'viewer')).statusCode,404);
  assert.equal((await call('GET',linkedImage,'bob')).statusCode,403);
  assert.equal((await call('DELETE',association,'agency',{linkId:alias})).statusCode,204);
  assert.equal((await call('GET',linked,'viewer')).statusCode,404);
  assert.equal((await call('GET',linkedImage,'viewer')).statusCode,404);
  const prospectShare = await call('POST',prospectReview+'/shares','staff',{days:1});
  assert.equal(prospectShare.statusCode,201);
  assert.equal(isPublicAuditPath(new URL(prospectShare.json().url).pathname),true);
  assert.equal(isPublicAuditPath('/audit-share-entry.mjs'),true);
  for (const path of ['/','/api/me','/api.mjs','/app.mjs','/api/agency/audits',prospectReview,prospectIntake]) {
    assert.equal(isPublicAuditPath(path),false,path);
  }
  if (browserPath) {
    const pendingId = '40000000-0000-4000-8000-000000000002';
    const screenshot=desktopFixture ?? await readFile(new URL('../src/audit-ready-findings.png',import.meta.url));
    const mobileScreenshot=mobileFixture ?? screenshot;
    const capture = bytes=>({...report.images.desktop,sha256:createHash('sha256').update(bytes).digest('hex'),
      width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)});
    const desktopCapture=capture(screenshot);
    const pendingReport = structuredClone(report);
    pendingReport.audit_id = pendingId;
    pendingReport.images = {desktop:desktopCapture,mobile:capture(mobileScreenshot)};
    pendingReport.evidence.push({...report.evidence[0],id:'mobile-capture',image_id:'mobile'});
    pendingReport.strategy.screenshot_reviews.mobile = {...report.strategy.screenshot_reviews.desktop,
      evidence_ids:['mobile-capture'],findings:[{...report.strategy.screenshot_reviews.desktop.findings[0],id:'mobile-logo',
        evidence_ids:['mobile-capture'],recommendation:'Validate the logo at small screen sizes.'}]};
    const encoded = screenshot.toString('base64');
    const crawlyRows=Array.from({length:11},(_,index)=>({
      source_domain:'verified-'+index+'.example',link_count:1,harmonic_rank:index+1,
      quality_rating:index<3?'High':'Low',is_suspicious:false,is_toxic:false
    }));
    pendingReport.measured_evidence.offpage={...pendingReport.measured_evidence.offpage,
      status:'available',http_status:200,total_links:11,referring_domains:11,authority_score:18,
      spam_score:4,spam_risk:'Very Low',backlink_records:crawlyRows};
    const pending = await app.inject({method:'POST',url:ingest.replace(id,pendingId),
      payload:{status:'draft',report:pendingReport,image_bytes:{desktop:encoded,mobile:mobileScreenshot.toString('base64')}},headers:{authorization:'Bearer ' + auditKey}});
    assert.equal(pending.statusCode,201,pending.body);
    await app.listen({port:4186,host:'127.0.0.1'});
    const origin = 'http://127.0.0.1:4186';
    const browser = await chromium.launch(browserPath === 'bundled' ? {} : {executablePath:browserPath});
    t.after(() => browser.close());
    const context = await browser.newContext({viewport:{width:390,height:844}, reducedMotion:'reduce'});
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + approved.replace('/api',''));
    await page.getByRole('heading',{name:'Audit unavailable'}).waitFor();
    await context.addCookies([{name:'quack_access',value:'viewer',url:origin}]);
    await page.goto(origin + approved.replace('/api','') + '#evidence');
    await page.reload();
    await page.locator('.scene-evidence:visible h1').waitFor({timeout:5000}).catch(async error => {
      throw new Error(error.message + '\n' + (await page.locator('body').innerText()) + '\n' + errors.join('\n'));
    });
    await page.locator('.evidence-screen img').evaluate(image => image.decode());
    assert.equal(await page.locator('.evidence-screen .hotspot').count(),5);
    const widths=[320,390,768,1024,1440,1920];
    const customerFixture=origin+approved.replace('/api','');
    const draftFixture=origin+draft.replace('/api','').replace(id,pendingId);
    async function snapshot(target,width,file,scrollTarget) {
      if (!screenshots) return;
      await target.setViewportSize({width,height:width<760?844:1000});
      if (scrollTarget) await target.locator(scrollTarget).evaluate(node=>node.scrollIntoView({block:'start'}));
      await target.screenshot({path:screenshots+'/'+file});
    }
    async function inspectWidth(target,width,selector) {
      await target.setViewportSize({width,height:width<760?844:1000});
      const measurements=await target.evaluate(selector=>{
        const root=document.documentElement;
        const scores=[...document.querySelectorAll(selector)].filter(node=>node.checkVisibility());
        const overflow=root.scrollWidth>root.clientWidth;
        const culprits=overflow?[...document.querySelectorAll('body *')].filter(node=>node.checkVisibility() &&
          node.getBoundingClientRect().right>root.clientWidth+1).slice(0,12).map(node=>[node.tagName,node.className?.baseVal??node.className]):[];
        return {overflow,culprits,scores:scores.length,split:scores.some(node=>{
          const range=document.createRange();
          range.selectNodeContents(node);
          return new Set([...range.getClientRects()].map(rect=>Math.round(rect.top))).size>1;
        })};
      },selector);
      assert.equal(measurements.overflow,false,'horizontal overflow at '+width+' for '+selector+' '+JSON.stringify(measurements.culprits));
      assert.ok(measurements.scores,'expected visible elements at '+width);
      assert.equal(measurements.split,false,'score wrapped at '+width);
    }
    await page.goto(customerFixture+'#scoring');
    await page.locator('.scene-scoring:visible .rubric-row').first().waitFor();
    for (const width of widths) await inspectWidth(page,width,'.rubric-index .score-value, .rubric-category-score .score-value, .rubric-grade .grade');
    assert.equal(await page.locator('.scene-scoring .rubric-row:visible').count(),20);
    assert.equal(await page.locator('.scene-scoring .rubric-reason:visible').count(),20);
    await page.getByRole('link',{name:/SEO fundamentals/}).click();
    assert.equal(await page.evaluate(()=>document.activeElement.textContent),'SEO fundamentals');
    await page.evaluate(()=>window.scrollTo(0,0));
    await snapshot(page,1440,'01-after-customer-scoring.png');
    for (const [chapter,selector] of [['executive','.scene-executive .score-value'],['technical','.scene-technical .metric-value strong']]) {
      await page.goto(customerFixture+'#'+chapter);
      await page.locator(selector).first().waitFor();
      for (const width of widths) await inspectWidth(page,width,selector);
    }
    await page.goto(draftFixture);
    await page.getByRole('heading',{name:'Audit unavailable'}).waitFor();
    await context.addCookies([{name:'quack_access',value:'staff',url:origin}]);
    await page.reload();
    const editorNav=page.getByRole('navigation',{name:'Audit editor sections'});
    await editorNav.getByRole('button',{name:'Scoring evidence',exact:true}).click();
    for (const width of widths) await inspectWidth(page,width,'.rubric-editor .score-value');
    for (const category of criteria) {
      await page.getByRole('navigation',{name:'Scoring categories'}).getByRole('button',{name:new RegExp(category.name)}).click();
      assert.equal(await page.locator('.editor-criterion:visible textarea[aria-invalid]').count(),4);
    }
    await page.getByRole('navigation',{name:'Scoring categories'}).getByRole('button',{name:/Conversion/}).click();
    const firstCheck = page.locator('.editor-criterion').filter({has:page.getByRole('heading',{name:'Next-step clarity',exact:true})});
    await firstCheck.getByRole('button',{name:/^0 ·/}).click();
    await firstCheck.getByLabel('Justification').fill('A documented severe failure in this fixture.');
    assert.match(await firstCheck.locator('.criterion-issue').innerText(),/Select an existing source/);
    await page.getByRole('button',{name:'Save draft'}).click();
    await page.getByText('Resolve the highlighted criterion before saving.').waitFor();
    await firstCheck.getByRole('checkbox',{name:/Desktop first viewport/}).first().check();
    const trust=page.locator('.editor-criterion').filter({has:page.getByRole('heading',{name:'Trust and proof',exact:true})});
    await trust.getByRole('button',{name:/^3 ·/}).click();
    await trust.getByRole('button',{name:'Choose or add evidence'}).click();
    await trust.getByRole('button',{name:'Add manual evidence',exact:true}).click();
    await trust.getByLabel('Evidence label').fill('Verified trust observation');
    await trust.getByLabel('Observation',{exact:true}).fill('The reviewer confirmed the trust signals.');
    await trust.getByRole('button',{name:'Attach evidence'}).click();
    assert.match(await page.locator('.editor-save-bar').innerText(),/38\/100.*2\/20 assessed/s);
    await page.evaluate(()=>window.scrollTo(0,0));
    await snapshot(page,1440,'02-after-agency-scoring.png','.review-workspace:visible .workspace-title');

    await editorNav.getByRole('button',{name:'Visual experience',exact:true}).click();
    await page.setViewportSize({width:1440,height:1000});
    const addBox=page.getByRole('button',{name:'Add centred box'});
    await page.locator('.editor-stage img').evaluate(image=>image.decode());
    for (let i=0;i<5;i++) await addBox.click();
    const formPanel=page.locator('.annotation-detail');
    await formPanel.getByLabel('Finding title').fill('Primary call-to-action clarity');
    await formPanel.getByLabel('Observation',{exact:true}).fill('The primary action competes with the introductory content.');
    await formPanel.getByLabel('Recommended next step',{exact:true}).fill('Give the primary action a dedicated position in the opening view.');
    assert.equal(await page.locator('.findings-list button[aria-pressed=true]').getByText('Primary call-to-action clarity',{exact:true}).count(),1);
    assert.equal(await page.locator('.editor-box[data-related=true]').count(),5);
    await page.getByRole('button',{name:'Add finding',exact:true}).click();
    await formPanel.getByLabel('Finding title').fill('Service scope');
    await formPanel.getByLabel('Observation',{exact:true}).fill('The list of services is below the first viewport.');
    await formPanel.getByLabel('Significance',{exact:true}).fill('New visitors may miss a service they need.');
    await formPanel.getByLabel('Recommended next step',{exact:true}).fill('Add a brief service list before the next section.');
    await page.locator('.editor-box').last().click();
    assert.equal(await formPanel.getByLabel('Finding title').inputValue(),'Primary call-to-action clarity');
    assert.equal(await page.locator('.editor-box[data-related=true]').count(),5);
    await page.getByRole('button',{name:'Undo',exact:true}).click();
    await page.getByRole('button',{name:'Redo',exact:true}).click();
    await formPanel.getByLabel('Move rectangle to finding').selectOption({label:'Service scope'});
    assert.equal(await formPanel.getByLabel('Finding title').inputValue(),'Service scope');
    assert.equal(await page.locator('.editor-box[data-related=true]').count(),1);
    await page.getByRole('button',{name:'Undo',exact:true}).click();
    assert.equal(await formPanel.getByLabel('Finding title').inputValue(),'Primary call-to-action clarity');
    await formPanel.getByRole('button',{name:'Delete finding',exact:true}).click();
    const deleteFinding=page.getByRole('dialog',{name:'Delete finding'});
    assert.match(await deleteFinding.innerText(),/5 linked rectangles/);
    await deleteFinding.getByRole('button',{name:'Keep finding'}).click();
    await page.getByLabel('Rectangle label').fill('Reviewed area');
    await page.getByLabel('Rectangle label').press('Tab');
    if (screenshots) {
      await formPanel.getByRole('button',{name:'Rectangle 1',exact:true}).click();
      await page.getByText('Precise coordinates',{exact:true}).click();
      for (const [edge,fraction] of [['Left',.1],['Right',.91],['Top',.1],['Bottom',.29]]) {
        await page.getByLabel(edge+' (px)').fill(String(Math.round((['Left','Right'].includes(edge)?desktopCapture.width:desktopCapture.height)*fraction)));
      }
      await page.getByRole('button',{name:'Apply coordinates'}).click();
    }
    await snapshot(page,1440,'03-after-agency-visual-desktop.png','.annotation-tabs');
    await page.getByRole('button',{name:'Mobile',exact:true}).click();
    assert.equal(await formPanel.getByLabel('Finding title').inputValue(),'Identity');
    for (let i=0;i<5;i++) await addBox.click();
    const lastBox = page.locator('.editor-box[data-command=box]');
    await lastBox.press('ArrowLeft');
    await page.getByRole('button',{name:'Remove box'}).click();
    await page.getByRole('button',{name:'Undo',exact:true}).click();
    await page.getByRole('button',{name:'Zoom in',exact:true}).click();
    assert.equal(await page.locator('.editor-box').count(),5);
    await page.getByRole('button',{name:'Fit',exact:true}).click();
    await page.getByRole('button',{name:'Draw rectangle',exact:true}).click();
    const stage=page.locator('.editor-stage');
    await stage.scrollIntoViewIfNeeded();
    const bounds=await stage.boundingBox();
    await page.mouse.move(bounds.x+bounds.width*.2,bounds.y+bounds.height*.18);
    await page.mouse.down();
    await page.mouse.move(bounds.x+bounds.width*.45,bounds.y+bounds.height*.39,{steps:5});
    await page.mouse.up();
    assert.equal(await page.locator('.editor-box').count(),6);
    await page.getByText('Precise coordinates',{exact:true}).click();
    const right=page.getByLabel('Right (px)');
    const beforeResize=Number(await right.inputValue());
    await right.fill(String(beforeResize+10));
    await page.getByRole('button',{name:'Apply coordinates'}).click();
    assert.equal(Number(await right.inputValue()),beforeResize+10);
    await page.getByRole('button',{name:'Remove box'}).click();
    for (const width of widths) await inspectWidth(page,width,'.editor-stage img');
    await page.locator('.annotation-tabs').scrollIntoViewIfNeeded();
    await snapshot(page,390,'04-after-agency-visual-mobile.png','.review-workspace:visible .workspace-title');
    await page.setViewportSize({width:390,height:844});
    await page.waitForFunction(()=>{
      const button=document.querySelector('.review-section-nav [aria-current=page]');
      const nav=button.parentElement.getBoundingClientRect();
      const bounds=button.getBoundingClientRect();
      return bounds.left>=nav.left-1 && bounds.right<=nav.right+1;
    });

    await editorNav.getByRole('button',{name:'Technical health',exact:true}).click();
    await page.getByText('Correct measured data',{exact:true}).click();
    await page.getByText('Backlink index',{exact:true}).click();
    await page.getByText('Import historical referring domains',{exact:true}).click();
    await page.getByLabel('Crawly JSON export').setInputFiles({name:'crawly.json',mimeType:'application/json',
      buffer:Buffer.from(JSON.stringify({backlinks:{rows:[{source_domain:'historic.example',link_count:1,
        harmonic_rank:2,domain_rating:'High',is_suspicious:false,is_toxic:false}]}}))});
    await page.getByRole('button',{name:'Use these referring domains'}).click();
    const backlinks=page.locator('details').filter({has:page.locator('summary').getByText('Backlink index',{exact:true})}).last();
    await backlinks.getByLabel('Why this is being corrected').fill('Verified historical Crawly export');
    await backlinks.getByLabel('Verification source URL').fill(url);

    await page.getByRole('button',{name:'Save draft'}).click();
    await page.getByText(/Changes saved/).waitFor();
    await page.reload();
    await editorNav.getByRole('button',{name:'Visual experience',exact:true}).click();
    await page.locator('.editor-box').first().waitFor();
    assert.equal(await page.locator('.editor-box').count(),5);
    assert.equal(await formPanel.getByLabel('Finding title').inputValue(),'Primary call-to-action clarity');
    await page.getByRole('button',{name:'Mobile',exact:true}).click();
    assert.equal(await page.locator('.editor-box').count(),5);
    const savedDraft=(await call('GET',draft.replace(id,pendingId),'staff')).json();
    assert.equal(savedDraft.report.strategy.rubric.conversion.next_step.score,0);
    const savedAnnotation=savedDraft.report.strategy.reviewed_annotations.find(box=>box.label==='Reviewed area');
    assert.equal(savedAnnotation.finding_id,'logo');
    assert.equal(savedDraft.measuredEvidence.offpage.backlink_records[0].source_domain,'historic.example');
    assert.equal(savedDraft.measuredEvidence.offpage.total_links,11);
    const embedded=await context.newPage({viewport:{width:1024,height:900}});
    await embedded.goto(origin+'/#audit-desk/'+ids.a+'/'+pendingId);
    await embedded.getByRole('navigation',{name:'Audit editor sections'}).getByRole('button',{name:'Scoring evidence',exact:true}).click();
    assert.equal(await embedded.locator('.editor-criterion:visible').count(),4);
    await embedded.setViewportSize({width:390,height:844});
    await embedded.getByRole('navigation',{name:'Audit editor sections'}).getByRole('button',{name:'Visual experience',exact:true}).click();
    assert.equal(await embedded.getByLabel('Finding title').inputValue(),'Primary call-to-action clarity');
    await embedded.close();
    const preview=await context.newPage();
    await preview.goto(draftFixture+'/preview#evidence');
    await preview.getByRole('button',{name:/^1 Primary call-to-action clarity/}).waitFor();
    await preview.locator('.evidence-screen .hotspot').last().click();
    assert.equal(await preview.locator('.finding.selected .finding-button').innerText(),'1\nPrimary call-to-action clarity');
    assert.equal(await preview.locator('.evidence-screen .hotspot[aria-pressed=true]').count(),5);
    for (const width of widths) await inspectWidth(preview,width,'.evidence-screen img');
    await preview.evaluate(()=>window.scrollTo(0,0));
    await snapshot(preview,1440,'05-after-customer-visual.png');
    await preview.emulateMedia({media:'print'});
    assert.equal(await preview.locator('.print-capture .hotspot:visible').count(),10);
    assert.match(await preview.locator('.print-captures').innerText(),/Primary call-to-action clarity/);
    assert.ok((await preview.pdf({format:'A4',printBackground:true})).subarray(0,5).equals(Buffer.from('%PDF-')));
    await preview.close();
    await page.getByRole('button',{name:'Publication checks'}).click();
    for (const input of await page.locator('.publication-checks input[type=checkbox]').all()) await input.check();
    await page.getByRole('button',{name:'Approve report'}).click();
    await page.getByRole('button',{name:'Confirm approval'}).click();
    await page.getByRole('heading',{name:'Report approved'}).waitFor();
    const latestShare = (await call('POST',shareManager,'staff',{days:1})).json();
    const link = new URL(latestShare.url);
    const signedOut = await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'});
    const customer = await signedOut.newPage();
    await customer.goto(origin+link.pathname+link.hash);
    await customer.getByRole('button',{name:'Chapters',exact:true}).click();
    await customer.getByRole('button',{name:/Technical health/}).click();
    assert.equal(await customer.locator('.backlink-panel tbody tr').count(),3);
    assert.equal(await customer.locator('.backlink-upgrade .specimen-row').count(),5);
    await customer.locator('.scene-technical').getByRole('button',{name:'Request a Pro Audit'}).click();
    const form = customer.getByRole('dialog',{name:'Request a Pro Audit'});
    await form.getByLabel('Your name').fill('Browser QA');
    await form.getByLabel('Email',{exact:true}).fill('browser@example.test');
    await form.getByLabel('What would you like to achieve?').fill('Refine our website navigation.');
    await form.getByRole('checkbox').check();
    await form.getByRole('button',{name:'Send request'}).click();
    await form.getByRole('heading',{name:'Your Pro audit request has been received.'}).waitFor();
    await form.getByRole('button',{name:'Close',exact:true}).click();
    await customer.setViewportSize({width:1280,height:900});
    await customer.getByRole('button',{name:/Your next steps/}).click();
    await customer.locator('.scene-roadmap').getByRole('button',{name:'Request a Pro Audit'}).click();
    await form.getByRole('heading',{name:'Your Pro audit request has been received.'}).waitFor();
    await form.getByRole('button',{name:'Close',exact:true}).click();
    await customer.emulateMedia({media:'print'});
    assert.equal(await customer.locator('.print-capture .hotspot:visible').count(),5);
    const pdf = await customer.pdf({format:'A4',printBackground:true});
    assert.ok(pdf.subarray(0,5).equals(Buffer.from('%PDF-')));
    await signedOut.close();
    assert.deepEqual(errors,[]);
    await context.close();
  }
});
