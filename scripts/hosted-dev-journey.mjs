import { randomUUID } from 'node:crypto';
import { get } from 'node:http';
import { sendEnquiry } from '../examples/signed-enquiry.mjs';

export class JourneyError extends Error {}

export function safeSmokeError(error) {
  if (error instanceof JourneyError) return error.message;
  if (error?.name==='TimeoutError' || error?.cause?.name==='TimeoutError') return 'The operation timed out.';
  const code=error?.cause?.code??error?.code;
  const transport={
    ECONNRESET:'The connection was reset.',
    ECONNREFUSED:'The connection was refused.',
    EADDRINUSE:'The local server port is already in use.',
    UND_ERR_SOCKET:'The HTTP connection closed before a response arrived.',
    UND_ERR_CONNECT_TIMEOUT:'The HTTP connection attempt timed out.',
    ETIMEDOUT:'The connection attempt timed out.',
    ERR_CONNECTION_RESET:'The browser connection was reset.',
    ERR_CONNECTION_REFUSED:'The browser connection was refused.',
    ERR_CONNECTION_CLOSED:'The browser connection closed before a response arrived.'
  };
  if (Object.hasOwn(transport,code)) return transport[code]+' ('+code+')';
  // Extract only a known transport code from wrapped Playwright errors.
  const known=String(error?.message??'').match(/\b(ECONNRESET|ECONNREFUSED|EADDRINUSE|ETIMEDOUT|ERR_CONNECTION_(?:RESET|REFUSED|CLOSED))\b/)?.[1];
  if (known) return transport[known]+' ('+known+')';
  return 'The operation failed. Raw diagnostics are suppressed to protect credentials.';
}

export async function checkpoint(label,run) {
  try { return await run(); }
  catch (error) { throw new JourneyError(label+' failed. '+safeSmokeError(error)); }
}
function expect(condition,message) {
  if (!condition) throw new JourneyError(message);
}
export async function checkPortalHealth(origin) {
  await Promise.all(['/healthz','/readyz'].map(path=>checkpoint('Check '+path,async()=>{
    // The replacement server uses the same address. Probe it on a new socket,
    // independent of the HTTP connections used before the restart.
    const status=await new Promise((resolve,reject)=>{
      const request=get(origin+path,{agent:false,signal:AbortSignal.timeout(12000)},response=>{
        response.once('error',reject);
        response.once('end',()=>resolve(response.statusCode));
        response.resume();
      });
      request.once('error',reject);
    });
    expect(status===200,'Expected HTTP 200, received '+status+'.');
  })));
}

async function call(context,origin,method,path,status,data) {
  const response=await context.request.fetch(origin+path,{method,headers:{Origin:origin},data,maxRedirects:0});
  expect(response.status()===status,method+' '+path.replace(/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/gi,':id')+' returned HTTP '+response.status()+' (expected '+status+').');
  return status===204?undefined:response.json();
}

async function signIn(page,identity,origin) {
  await page.goto(origin+'/');
  await page.getByLabel('Email',{exact:true}).fill(identity.email);
  await page.getByLabel('Password',{exact:true}).fill(identity.password);
  const result=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/auth/sign-in');
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  expect((await result).status()===204,'Development user sign-in failed. Check credentials and email confirmation.');
  await page.getByRole('heading',{name:'Sign in',exact:true}).waitFor({state:'hidden'});
}

async function addOrganisation(page,origin,name,domain) {
  await page.goto(origin+'/#admin');
  await page.getByRole('button',{name:'Add workspace',exact:true}).click();
  const dialog=page.getByRole('dialog');
  await dialog.getByLabel('Business name').fill(name);
  await dialog.getByLabel('Website URL').fill(domain);
  const response=page.waitForResponse(item=>new URL(item.url()).pathname==='/api/agency/organisations' && item.request().method()==='POST');
  await dialog.getByRole('button',{name:'Create workspace',exact:true}).click();
  const created=await response;
  expect(created.status()===201,'Workspace creation returned HTTP '+created.status()+'.');
  const row=await created.json();
  await page.getByRole('heading',{name:'Agency Admin',exact:true,level:1}).waitFor();
  return row;
}

export async function verifyJourney({browser,origin,identities,restart,signingKey,report=()=>{},recordFixture=()=>{}}) {
  const contexts=[];
  let stage='Sign in to the development accounts';
  try {
    for (const identity of identities) {
      const context=await browser.newContext({acceptDownloads:false});
      contexts.push(context);
      const page=await context.newPage();
      page.setDefaultTimeout(20_000);
      await signIn(page,identity,origin);
    }
    stage='Verify identities and refresh the member session';
    const [agency,a,b]=contexts;
    const agencyPage=agency.pages()[0];
    const account=await call(agency,origin,'GET','/api/me',200);
    expect(account.agency==='agency_admin','The configured agency identity must have agency_admin.');
    const aBefore=await call(a,origin,'GET','/api/me',200);
    const bBefore=await call(b,origin,'GET','/api/me',200);
    expect(!aBefore.agency && !bBefore.agency,'Use non-agency identities for the tenant checks.');
    expect(new Set([account.user.id,aBefore.user.id,bBefore.user.id]).size===3,'Use three distinct Supabase users.');
    await call(a,origin,'POST','/api/auth/refresh',204);
    report('Authenticated agency and two separate members. Refreshed a portal session.');

    stage='Create the workspaces, register websites and accept memberships';
    const run=randomUUID();
    await recordFixture({run,event:'started',at:new Date().toISOString()});
    const nameA='Development smoke '+run+' A';
    const nameB='Development smoke '+run+' B';
    const orgA=await addOrganisation(agencyPage,origin,nameA,'https://'+run+'-a.example.invalid');
    await recordFixture({run,event:'workspace',organisationId:orgA.id,websiteId:orgA.websiteId});
    const orgB=await addOrganisation(agencyPage,origin,nameB,'https://'+run+'-b.example.invalid');
    await recordFixture({run,event:'workspace',organisationId:orgB.id,websiteId:orgB.websiteId});
    const baseA='/api/orgs/'+orgA.id;
    const baseB='/api/orgs/'+orgB.id;
    const siteA=await call(agency,origin,'POST',baseA+'/websites',201,{domain:'https://'+run+'-forms-a.example.invalid'});
    const siteB=await call(agency,origin,'POST',baseB+'/websites',201,{domain:'https://'+run+'-forms-b.example.invalid'});
    await recordFixture({run,event:'websites',websiteIds:[siteA.id,siteB.id]});
    await call(agency,origin,'POST',baseA+'/onboarding/ready',200);
    await call(agency,origin,'POST',baseB+'/onboarding/ready',200);
    const inviteA=await call(agency,origin,'POST',baseA+'/invitations',201,{email:identities[1].email,role:'member'});
    const inviteB=await call(agency,origin,'POST',baseB+'/invitations',201,{email:identities[2].email,role:'member'});
    const [pageA,pageB]=[a.pages()[0],b.pages()[0]];
    // Add invitations through normal browser boot, including the hash-fragment flow.
    await pageA.goto('about:blank');
    await pageA.goto(inviteA.url);
    await pageA.getByRole('button',{name:'Continue',exact:true}).click();
    await pageA.getByRole('heading',{name:nameA,exact:true,level:1}).waitFor();
    await pageB.goto('about:blank');
    await pageB.goto(inviteB.url);
    await pageB.getByRole('button',{name:'Continue',exact:true}).click();
    await pageB.getByRole('heading',{name:nameB,exact:true,level:1}).waitFor();
    const belongs=async (ctx,allowed,denied)=>{
      const me=await call(ctx,origin,'GET','/api/me',200);
      expect(me.organisations.some(item=>item.id===allowed&&item.role==='member') &&
        !me.organisations.some(item=>item.id===denied),'The member workspace list did not match the assigned membership.');
    };
    await belongs(a,orgA.id,orgB.id);
    await belongs(b,orgB.id,orgA.id);
    report('Created two workspaces and verified separate portal memberships and registered websites.');

    stage='Deliver signed enquiries and verify tenant isolation';
    const send=async (org,site,suffix)=>{
      const secret=await signingKey(org,site);
      const body={formId:'development-smoke',submissionId:randomUUID(),name:'Development enquiry '+suffix,
        email:'synthetic@example.invalid',message:'Synthetic development submission for the sample suburb.',service:'Test service'};
      const signed={origin,websiteId:site,signingKey:secret};
      const first=await sendEnquiry(signed,body);
      const retry=await sendEnquiry(signed,body);
      expect(first.id===retry.id&&first.duplicate===false&&retry.duplicate===true,'The signed enquiry retry created a second record.');
      return first.id;
    };
    const leadA=await send(orgA.id,siteA.id,'A');
    const leadB=await send(orgB.id,siteB.id,'B');
    const routed=async (ctx,own,foreign,ownLead,foreignLead)=>{
      await call(ctx,origin,'GET',own+'/enquiries/'+ownLead,200);
      await call(ctx,origin,'GET',foreign+'/workspace',403);
      await call(ctx,origin,'GET',foreign+'/enquiries/'+foreignLead,403);
      await call(ctx,origin,'GET',own+'/enquiries/'+foreignLead,404);
      await call(ctx,origin,'PATCH',foreign+'/enquiries/'+foreignLead,403,{status:'Reviewed'});
    };
    await routed(a,baseA,baseB,leadA,leadB);
    await routed(b,baseB,baseA,leadB,leadA);
    await call(a,origin,'POST','/api/agency/organisations',403,{name:'Denied smoke fixture',kind:'trade',domain:'https://denied.example.invalid'});
    report('Verified signed delivery, deduplication and two-way tenant denial including nested enquiry IDs.');

    stage='Save the enquiry, project and support request';
    await pageA.getByRole('link',{name:'Enquiries',exact:true}).click();
    await pageA.getByRole('button',{name:/Development enquiry A/}).click();
    const lead=pageA.getByRole('dialog');
    await lead.locator('select[name="status"]').selectOption('Contacted');
    await lead.getByLabel('Add a note').fill('Synthetic enquiry note.');
    await lead.getByRole('button',{name:'Save enquiry'}).click();
    await pageA.getByRole('cell',{name:'Contacted',exact:true}).waitFor();
    await pageA.goto(origin+'/#projects');
    await pageA.getByRole('button',{name:'New request',exact:true}).click();
    const request=pageA.getByRole('dialog');
    await request.getByLabel('Subject').fill('Synthetic support request');
    await request.getByLabel('Details').fill('Development verification only.');
    await request.getByRole('button',{name:'Create request',exact:true}).click();
    await pageA.getByRole('button',{name:/Synthetic support request/}).waitFor();

    const projectId=randomUUID();
    await call(agency,origin,'PUT',baseA+'/projects/'+projectId,200,{
      name:'Synthetic development project',description:'Development verification only.',status:'In progress',
      milestones:[{name:'Verified milestone',complete:true}]
    });
    const workspace=await call(agency,origin,'GET',baseA+'/workspace',200);
    const requestId=workspace.requests.find(item=>item.subject==='Synthetic support request')?.id;
    expect(requestId,'The member support request was unavailable to agency administration.');
    await call(agency,origin,'PATCH',baseA+'/requests/'+requestId,200,{status:'Resolved',reply:'Synthetic agency response.'});
    await call(b,origin,'PATCH',baseB+'/requests/'+requestId,404,{reply:'Cross-workspace check.'});
    await agencyPage.goto(origin+'/#admin');
    await agencyPage.getByLabel('Switch organisation').selectOption(orgA.id);
    await agencyPage.getByRole('heading',{name:'Agency Admin',exact:true,level:1}).waitFor();
    await agencyPage.getByRole('button',{name:/Synthetic support request/}).waitFor();
    report('Verified enquiry edits, projects, support, and the agency request queue.');

    stage='Verify persistence and session continuity after restart';
    await checkpoint('Restart the portal',restart);
    report('Restarted the portal. Health and database readiness both returned HTTP 200.');
    await checkpoint('Read the persisted enquiry using the existing member session',async()=>{
      const saved=await call(a,origin,'GET',baseA+'/enquiries/'+leadA,200);
      expect(saved.status==='Contacted'&&saved.notes.includes('Synthetic enquiry note.'),'Expected the saved status and note after restart.');
    });
    await checkpoint('Read the persisted project and support request using the existing member session',async()=>{
      const restored=await call(a,origin,'GET',baseA+'/workspace',200);
      expect(restored.projects.some(item=>item.id===projectId&&item.milestones[0]?.complete),'Expected the saved project and completed milestone after restart.');
      expect(restored.requests.some(item=>item.id===requestId&&item.status==='Resolved'&&item.replies.includes('Synthetic agency response.')),
        'Expected the resolved support request and agency reply after restart.');
    });
    await checkpoint('Reload the member browser after restart',()=>pageA.reload());
    const selector=pageA.getByLabel('Switch organisation');
    await checkpoint('Reopen the smoke organisation in the member browser',async()=>{
      if (await selector.inputValue()!==orgA.id) {
        await selector.selectOption(orgA.id);
        await pageA.getByRole('heading',{name:nameA,exact:true,level:1}).waitFor();
        await pageA.goto(origin+'/#projects');
      }
    });
    await checkpoint('Open Projects & Requests after restart',()=>pageA.getByRole('heading',{name:'Projects & Requests',exact:true,level:1}).waitFor());
    await checkpoint('Find the persisted project in the browser',()=>pageA.getByRole('heading',{name:'Synthetic development project',exact:true}).waitFor());
    await checkpoint('Sign out in the member browser',async()=>{
      await pageA.getByRole('button',{name:'Sign out',exact:true}).click();
      await pageA.getByRole('heading',{name:'Sign in',exact:true}).waitFor();
    });
    await checkpoint('Verify the signed-out API session is denied',()=>call(a,origin,'GET','/api/me',401));
    await recordFixture({run,event:'verified',at:new Date().toISOString()});
    report('Verified persisted records and a surviving session after restart, then verified sign-out.');
  } catch (error) {
    if (error instanceof JourneyError) throw error;
    throw new JourneyError(stage+' failed. '+safeSmokeError(error));
  } finally {
    await Promise.all(contexts.map(context=>context.close()));
  }
}
