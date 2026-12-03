import { demoMode } from './runtime.mjs';
import { api, createPortalData } from './api.mjs';
import { TIMEZONE, PERIODS, METRICS, PROFILES, STATUSES, GRADES, period, offset, summary, series, observe, qualify, effectiveGrade, isGenuine, inRange, formatDate } from './domain.mjs';
import { icon, escape as e, num, select, badge, gradeBadge, statusBadge, button } from './ui.mjs';
import { chart } from './charts.mjs';
import * as screens from './screens.mjs';

const dataSource = demoMode ? (await import('./demo.mjs')).demo : createPortalData();
const app = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const toast = document.querySelector('#toast');
const nav = [
  ['overview','Overview','home'], ['analytics','Website Analytics','analytics'], ['enquiries','Enquiries','message'],
  ['actions','Action Centre','bolt'], ['outcomes','Bookings & Revenue','card'], ['crm','CRM','layers'], ['projects','Projects & Requests','layers'],
  ['services','My Services','overview'], ['settings','Settings & Integrations','settings'], ['admin','Agency Admin','shield']
];
const handlers = {overview:screens.overview,analytics:screens.analytics,enquiries:screens.enquiries,actions:screens.actions,
  outcomes:screens.outcomes,crm:screens.crm,projects:screens.projects,services:screens.services,settings:screens.settings,admin:screens.admin};
const blankFilters = () => ({search:'',grade:'',status:'',service:'',source:'',sort:'latest',aged:''});
const state = {orgId:dataSource.getPreference('orgId') || 'northline', days:30, metric:'sessions', pageNumber:1, filters:blankFilters(), mobile:false, theme:dataSource.getPreference('theme') || 'light', preview:false };
let ctx, releaseChart=()=>{}, timer, trigger, pendingInvite, pendingVerification, pendingGoogle, loading=false;
let pollingKey='', stopPolling=()=>{}, realtime, syncIssues;
const crmView={tab:'overview',filters:{page:1},key:'',loading:false,result:null,error:''};
const auditView={key:'',page:1,filters:{},loading:false,result:null,error:''};
const canWrite = org => demoMode || Boolean(dataSource.account?.agency || ['owner','admin','member'].includes(org.role));
const canAdmin = org => demoMode || dataSource.account?.agency==='agency_admin' || ['owner','admin'].includes(org.role);
const isAgency = () => demoMode || Boolean(dataSource.account?.agency);
const canOnboard = () => demoMode || dataSource.account?.agency==='agency_admin';
const mobileLayout = matchMedia('(max-width: 820px)');
const currentRoute = () => location.hash.slice(1).split('/')[0] || 'overview';
const auditReviewIds=()=>/^#audit-desk\/([\da-f-]{36})\/([\da-f-]{36})$/i.exec(location.hash)?.slice(1);
function route(id) {
  state.mobile=false;
  if (!demoMode && id==='enquiries' && ctx) return loadPortal(ctx.org.id,id);
  if (location.hash === '#'+id || !location.hash&&id==='overview') render(true);
  else location.hash = id;
}
function flash(message) {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(timer);
  timer = setTimeout(() => toast.classList.remove('show'), 4200);
}
function titleFor(id) {
  if(id==='audit-desk') return 'Agency Audit Desk';
  if(id==='approved-reports') return 'Approved Reports';
  if (id === 'outcomes' && ctx.org.outcome === 'Orders') return 'Orders & Revenue';
  return nav.find(item => item[0]===id)?.[1] || 'Overview';
}
function theme() {
  document.documentElement.dataset.theme = state.theme;
}
function buildContext() {
  const organisations = dataSource.organisations();
  const org = organisations.find(item=>item.id===state.orgId) || organisations[0];
  const data = dataSource.get(org.id);
  const profile = dataSource.profile(org), required = profile.required;
  const range = period(state.days,data.end), before = period(state.days,offset(range.start,-1));
  const leads = data.leads.filter(item=>inRange(item,range)), genuineLeads = leads.filter(item=>isGenuine(item,required));
  return {org, data, organisations, profile, required, range, before, leads, genuineLeads, genuineIds:new Set(genuineLeads.map(lead=>lead.id)),
    totals:summary(data,range,required), previous:summary(data,before,required), outcomes:data.outcomes.filter(item=>inRange(item,range)),
    demoMode, canWrite:canWrite(org), canAdmin:canAdmin(org), canOnboard:canOnboard(),
    realtime:realtime?.org===org.id?realtime.value:null,syncIssues,
    insights:observe(data,range,required,profile).filter(item=>!data.feedback?.some(row=>row.insight===item.id && row.periodEnd===range.end && row.state==='dismissed')), requests:dataSource.requests(org.id), getRequests:id=>dataSource.requests(id), history:dataSource.history(org.id),
    days:state.days,metric:state.metric,filters:state.filters,pageNumber:state.pageNumber,crmView,auditView,
    getSeries:(key,prior=false)=>series(data,prior?before:range,required,key)};
}
function navLink([id,label,symbol], active) {
  if ((id==='outcomes' && !ctx.org.outcome) || (id==='admin' && !isAgency()) || (['enquiries','crm'].includes(id)&&!ctx.canWrite)) return '';
  return '<a href="#'+id+'" data-action="go:'+id+'" class="nav-link '+(active===id?'active':'')+'" '+(active===id?'aria-current="page"':'')+'>'+icon(symbol,18)+'<span>'+e(titleFor(id))+'</span>'+(id==='actions'&&ctx.insights.length?'<small>'+ctx.insights.length+'</small>':'')+'</a>';
}
const workspaceBackdrop = `<svg class="workspace-backdrop" viewBox="0 0 1406 335" preserveAspectRatio="none" aria-hidden="true" focusable="false">
  <defs>
    <linearGradient id="backdrop-drift" x1="0" x2="0" y1="0" y2="1">
      <stop stop-color="var(--wave-back)"/><stop offset="1" stop-color="var(--wave-fade)" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="backdrop-crest" x1="0" x2=".9" y1=".25" y2=".86">
      <stop stop-color="var(--wave-edge)" stop-opacity=".12"/><stop offset=".4" stop-color="var(--wave-strong)"/>
      <stop offset="1" stop-color="var(--wave-fade)" stop-opacity=".08"/>
    </linearGradient>
    <linearGradient id="backdrop-fold" x1=".22" x2=".55" y1=".07" y2="1">
      <stop stop-color="var(--wave-edge)" stop-opacity=".65"/><stop offset=".45" stop-color="var(--wave-mid)"/>
      <stop offset="1" stop-color="var(--wave-fade)" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <path d="M0 42 C271 37 476 186 728 117 S1068 106 1178 119 S1359 102 1406 49 V335 H0Z" fill="url(#backdrop-drift)" opacity=".25"/>
  <path d="M470 272 C627 228 681 125 808 68 S1031 76 1152 119 S1335 142 1406 103 V335 H470Z"
    fill="url(#backdrop-crest)" stroke="var(--wave-edge)" stroke-opacity=".65" stroke-width="2"/>
  <path d="M641 302 C760 266 760 167 884 139 S1056 173 1196 191 S1350 201 1406 198 V335 H641Z"
    fill="url(#backdrop-fold)" stroke="var(--wave-edge)" stroke-opacity=".75" stroke-width="2"/>
  <path d="M772 307 C830 252 840 193 903 173 S1011 205 1074 233 S1251 274 1406 233 V335 H772Z" fill="url(#backdrop-drift)"/>
</svg>`;
function shell(active, content) {
  const {org,organisations}=ctx;
  const themeButton='<button class="icon-button theme-button" data-action="theme" aria-label="Switch to '+(state.theme==='dark'?'light':'dark')+' theme">'+icon(state.theme==='dark'?'sun':'moon',18)+'</button>';
  const accountInitials=(demoMode?'QS':dataSource.account?.user.email?.split('@')[0].slice(0,2).toUpperCase()) || org.initials;
  const approved=demoMode?'':navLink(['approved-reports','Approved Reports','overview'],active);
  const desk=demoMode||!isAgency()?'':navLink(['audit-desk','Agency Audit Desk','shield'],active);
  const group = (label, key) => '<div class="nav-group"><div class="nav-label">'+label+'</div>'+nav.slice(...key).map(item=>navLink(item,active)).join('')+'</div>';
  return '<div class="layout"><button aria-label="Close navigation" class="mobile-scrim '+(state.mobile?'visible':'')+'" data-action="menu"></button>'+
    '<aside class="sidebar '+(state.mobile?'open':'')+'" aria-label="Main navigation"><a href="#overview" data-action="go:overview" class="brand"><img src="./mark.svg" width="41" height="41" alt=""><span>Quack Portal<small>CLIENT PORTAL</small></span></a>'+
    '<label class="org-switch"><span class="org-avatar">'+icon('overview',22)+'</span><span class="org-caption"><strong>'+e(org.name)+'</strong><small>'+e(PROFILES[org.kind].label)+'</small></span>'+icon('down',16)+
      '<select aria-label="Switch organisation" data-control="org">'+select(organisations.map(item=>[item.id,item.name]),org.id)+'</select></label>'+
    '<nav><div class="nav-group"><div class="nav-label">WORKSPACE</div>'+nav.slice(0,6).map(item=>navLink(item,active)).join('')+approved+'</div>'+
    group('QUACK STUDIOS',[6,9])+(isAgency()?'<div class="nav-group"><div class="nav-label">ADMINISTRATION</div>'+navLink(nav[9],active)+desk+'</div>':'')+'</nav>'+
    '<div class="sidebar-footer">'+(demoMode
      ? '<div class="demo-note"><span class="demo-dot"></span><span><strong>Demo workspace</strong><small>Sample data and local changes</small></span></div><div class="account"><span class="account-avatar">QS</span><span><strong>Quack Studios</strong><small>Demo account</small></span></div>'
      : button('Account settings','account','user')+button('Sign out','sign-out','logout'))+themeButton+'</div></aside>'+
    '<div class="workspace '+(active==='overview'?'workspace-overview':'')+'" '+(state.mobile&&mobileLayout.matches?'inert':'')+'>'+workspaceBackdrop+
    '<header class="topbar"><div class="breadcrumbs"><button class="icon-button menu-button" aria-label="Toggle navigation" aria-expanded="'+state.mobile+'" data-action="menu">'+icon('menu')+'</button>'+
    '<label class="toolbar-org"><select aria-label="Workspace in toolbar" data-control="org">'+select(organisations.map(item=>[item.id,item.name]),org.id)+'</select>'+icon('down',14)+'</label>'+
    (active==='overview'?'':'<span class="breadcrumb-divider">'+icon('chevron',13)+'</span><strong>'+e(titleFor(active))+'</strong>')+'</div>'+
    '<div class="top-actions"><label class="select-shell date-select">'+icon('calendar',16)+'<select aria-label="Reporting period" data-control="days">'+select(PERIODS.map(days=>[days,days===365?'Last 12 months':'Last '+days+' days']),state.days)+'</select>'+icon('down',14)+'</label>'+
    '<button class="button export-button" data-action="export" aria-label="Export performance report">'+icon('download',16)+'<span>Export</span></button>'+
    (ctx.canWrite?'<a class="icon-button toolbar-icon toolbar-search" href="#enquiries" data-action="go:enquiries" aria-label="Open enquiries">'+icon('search',20)+'</a>':'')+
    '<a class="icon-button toolbar-icon" href="#actions" data-action="go:actions" aria-label="Open Action Centre">'+icon('bell',21)+(ctx.insights.length?'<span class="notification-dot" aria-hidden="true"></span>':'')+'</a>'+
    (demoMode?'<span class="account-avatar" aria-hidden="true">'+e(accountInitials)+'</span>':'<button class="account-avatar toolbar-account" data-action="account" aria-label="Open account settings">'+e(accountInitials)+'</button>')+'</div></header>'+
    '<main id="main" tabindex="-1" class="main">'+(state.preview?'<div class="preview-banner">'+icon('shield',17)+'<span>Agency preview · '+e(org.name)+'</span>'+button('Return to admin','exit-preview')+'</div>':'')+content+
    '<footer class="main-footer"><span>Quack Portal <span>·</span> Quack Studios</span><span>'+(demoMode?'Demonstration workspace':'Client workspace')+'</span></footer></main></div></div>';
}
function render(focus = false) {
  if (!demoMode && (loading || !dataSource.get(state.orgId))) return;
  releaseChart();
  ctx = buildContext();
  let active = currentRoute();
  const audits=!demoMode&&(active==='approved-reports'||active==='audit-desk'&&isAgency());
  if (!audits&&(!Object.hasOwn(handlers,active) || (active==='outcomes'&&!ctx.org.outcome) || (active==='admin'&&!isAgency()) || (['enquiries','crm'].includes(active)&&!ctx.canWrite))) active='overview';
  if(active==='crm'&&!demoMode) void loadCrm(ctx.org.id);
  document.title = titleFor(active) + ' · Quack Portal';
  const reviewing=active==='audit-desk'&&auditReviewIds();
  if(audits&&!reviewing) void loadAuditList(active,ctx.org.id);
  app.innerHTML = shell(active,reviewing?'<div id="audit-embedded" class="panel"></div>':
    audits?screens.auditList(ctx,active==='audit-desk'):handlers[active](ctx));
  if(reviewing) { auditView.key=''; void renderAuditReview(reviewing); }
  updatePolling();
  const element = document.querySelector('#trend');
  if (element) releaseChart=chart(element,ctx.getSeries(ctx.metric),ctx.getSeries(ctx.metric,true),METRICS[ctx.metric].short,ctx.metric==='rate');
  if (focus) {
    const main=document.querySelector('#main');
    main.focus({preventScroll:true});
    window.scrollTo(0,0);
  }
}
async function renderAuditReview([org,id]) {
  const host=document.querySelector('#audit-embedded');
  host.dataset.auditEditorHost='';
  const shadow=host.attachShadow({mode:'open'});
  const style=Object.assign(document.createElement('link'),{rel:'stylesheet',href:'/audit.css'});
  const view=document.createElement('div');
  view.textContent='Opening audit…';
  shadow.append(style,view);
  try {
    const {openAuditReview}=await import('./audit-entry.mjs');
    if(host.isConnected) await openAuditReview(view,org,id,'/#audit-desk');
  } catch(error) { view.textContent=error.message; }
}
async function loadAuditList(route,org) {
  const agency=route==='audit-desk';
  const params=new URLSearchParams({page:auditView.page,...auditView.filters});
  const path=agency?'/agency/audits?'+params:'/orgs/'+encodeURIComponent(org)+'/audits';
  if(auditView.key===path) return;
  const attempt=Symbol();
  Object.assign(auditView,{key:path,attempt,loading:true,result:null,error:''});
  try {
    const result=await api(path);
    if(auditView.attempt===attempt) auditView.result=result;
  } catch(error) {
    if(auditView.attempt===attempt) auditView.error=error.message;
  } finally {
    if(auditView.attempt===attempt) {
      auditView.loading=false;
      if(currentRoute()===route&&!auditReviewIds()&&ctx?.org.id===org) render();
    }
  }
}
const crmPath=org=>'/orgs/'+encodeURIComponent(org)+'/crm';
async function loadCrm(org) {
  if(crmView.org!==org) Object.assign(crmView,{org,tab:'overview',filters:{page:1}});
  const params=new URLSearchParams({tab:crmView.tab,days:state.days,...crmView.filters});
  const key=org+'?'+params;
  if(crmView.key===key) return;
  const attempt=Symbol();
  Object.assign(crmView,{key,attempt,loading:true,result:null,error:''});
  try {
    const result=await api(crmPath(org)+'?'+params);
    if(crmView.attempt===attempt) crmView.result=result;
  } catch(error) {
    if(crmView.attempt===attempt) crmView.error=error.message;
  } finally {
    if(crmView.attempt===attempt) {
      crmView.loading=false;
      if(ctx?.org.id===org&&currentRoute()==='crm') render();
    }
  }
}
async function crmSettings() {
  const org=ctx.org.id;
  const data=await api(crmPath(org)+'/settings');
  if(ctx?.org.id!==org) return;
  const row=data.connection;
  const selected=row?.mapping?.pipelineId??'';
  const stages=id=>row?.pipelines.find(pipeline=>pipeline.id===id)?.stages.map(stage=>[stage.id,stage.name])??[];
  const form=data.configured&&data.accounts.length?
    '<form class="stack-form" data-form="crm-connect"><label>Provider<select name="provider"><option value="highlevel">GoHighLevel</option></select></label>'+
    '<label>Authorised sub-account<select name="accountId" required>'+select([['','Select a location'],...data.accounts],row?.accountId??'')+
    '</select></label>'+formActions(row?'Test and reconnect':'Test and connect')+'</form>':
    '<p class="form-note">Set up a private integration token for this location on the portal host. Credentials are managed server-side.</p>';
  const status=row?'<div class="dialog-section"><h3>'+e(row.name)+'</h3>'+
    '<p>'+e(data.lastSyncedAt?'Last successful sync '+new Date(data.lastSyncedAt).toLocaleString('en-AU'):'Awaiting first successful sync.')+'</p>'+
    (data.errorCode?'<p>'+e(screens.crmIssue(data.errorCode))+'</p>':'')+
    (data.retryAfter?'<p>Retry after '+e(new Date(data.retryAfter).toLocaleString('en-AU'))+'</p>':'')+
    '<div class="form-actions">'+button('Sync CRM','crm-sync')+button('Disconnect CRM','crm-disconnect')+'</div></div>':'';
  const settings=row?'<form class="stack-form" data-form="crm-settings"><label><span><input name="clientAccess" type="checkbox"'+
    (row.clientAccess?' checked':'')+'> Allow workspace owners, admins and members to view CRM records</span></label>'+
    '<label>Audit pipeline<select name="pipelineId">'+select([['','No audit mapping'],...row.pipelines.map(item=>[item.id,item.name])],selected)+
    '</select></label><label>Audit requested stage<select name="requestedStageId">'+select(stages(selected),row.mapping?.requestedStageId)+
    '</select></label><label>Audit in preparation stage (optional)<select name="preparationStageId">'+
    select([['','No preparation stage'],...stages(selected)],row.mapping?.preparationStageId)+
    '</select></label><label>Audit sent stage<select name="sentStageId">'+select(stages(selected),row.mapping?.sentStageId)+
    '</select></label>'+formActions('Save CRM settings')+'</form>':'';
  show('CRM connection',ctx.org.name,status+form+settings);
  const settingsForm=dialog.querySelector('[data-form="crm-settings"]');
  settingsForm?.elements.pipelineId.addEventListener('change',event=>{
    for(const name of ['requestedStageId','sentStageId']) settingsForm.elements[name].innerHTML=select(stages(event.target.value),'');
    settingsForm.elements.preparationStageId.innerHTML=select([['','No preparation stage'],...stages(event.target.value)],'');
  });
}
async function crmContact(id) {
  const org=ctx.org.id;
  const {contact,opportunities}=await api(crmPath(org)+'/contacts/'+encodeURIComponent(id));
  if(ctx?.org.id!==org||currentRoute()!=='crm') return;
  const rows=[['Email',contact.email],['Phone',contact.phone],['Company',contact.company],['Lead source',contact.source],
    ...contact.fields.map(field=>['Custom field '+field.id,field.value])];
  show(contact.name,'CRM contact','<dl class="lead-fields">'+rows.map(([label,value])=>'<div><dt>'+e(label)+'</dt><dd>'+e(value||'—')+'</dd></div>').join('')+
    '</dl><div class="dialog-section"><h3>Associated opportunities</h3>'+
    (opportunities.length?'<ul class="notes">'+opportunities.map(row=>'<li>'+e(row.name)+' · '+e(row.status)+'</li>').join('')+'</ul>':'<p>No opportunities linked.</p>')+
    '</div>'+(contact.url?'<a class="button" target="_blank" rel="noopener noreferrer" href="'+e(contact.url)+'">Open in GoHighLevel</a>':''));
}
function updatePolling() {
  const route=currentRoute();
  const org=ctx?.org.id;
  const key=!demoMode&&!loading&&!document.hidden&&org&&app.querySelector('.layout')?org+' '+state.days+' '+route:'';
  if (pollingKey===key) return;
  stopPolling();
  pollingKey=key;
  if (!key) return;
  const timers=new Set();
  let running=true;
  stopPolling=()=>{
    running=false;
    for (const timeout of timers) clearTimeout(timeout);
    pollingKey='';
  };
  const repeat=(delay,task,first=0)=>{
    const next=ms=>{
      const timeout=setTimeout(async()=>{
        timers.delete(timeout);
        if (!running||document.hidden||currentRoute()!==route) return;
        try { await task(); } catch { /* Keep the previous data available. */ }
        if (running) next(delay);
      },ms);
      timers.add(timeout);
    };
    next(first);
  };
  if (route==='analytics'&&document.querySelector('#realtime-reading')) {
    repeat(90000,async()=>{
      let value;
      try { value=await dataSource.google(org,'ga4','realtime'); }
      catch { value={...(realtime?.org===org?realtime.value:{}),status:'stale'}; }
      if (!running||document.hidden||value.status==='pending'&&realtime?.org===org) return;
      realtime={org,value};
      const reading=document.querySelector('#realtime-reading');
      if (reading) reading.innerHTML=screens.realtimeReading(value,ctx.org.timezone);
    });
  }
  if (['analytics','overview','enquiries'].includes(route)) {
    repeat(120000,async()=>{
      if (dialog.open||app.contains(document.activeElement)&&document.activeElement.matches('input,select,textarea')) return;
      if (await dataSource.refreshReporting(org,state.days)&&running&&!document.hidden) render();
    },120000);
  }
  if (route==='admin'&&canOnboard()) {
    repeat(120000,async()=>{
      const [issues,updated]=await Promise.all([dataSource.syncFailures().catch(()=>null),dataSource.refreshConnections(org).catch(()=>false)]);
      if (!running) return;
      syncIssues=issues;
      if (updated&&!dialog.open) render();
      const panel=running&&document.querySelector('#google-sync-issues');
      if (panel) panel.innerHTML=syncIssues?screens.googleSyncIssues(syncIssues,ctx.org.timezone):'<p class="panel-foot">Connection status is temporarily unavailable.</p>';
    });
  }
  if (route==='settings') repeat(120000,async()=>{
    if (dialog.open||app.contains(document.activeElement)&&document.activeElement.matches('input,select,textarea')) return;
    if (await dataSource.refreshConnections(org)&&running) render();
  },120000);
}
function refreshResults() {
  ctx = buildContext();
  const results=document.querySelector('#results');
  if (results) results.innerHTML=screens.leadRows(ctx);
}
function show(title, subtitle, content, mode = '') {
  if (!dialog.open) trigger = document.activeElement;
  dialog.className = mode;
  dialog.innerHTML = '<div class="dialog-head"><div><h2 id="dialog-title">'+e(title)+'</h2><p>'+e(subtitle)+'</p></div><button class="icon-button" data-action="close" aria-label="Close dialog">'+icon('close',20)+'</button></div><div class="dialog-body"><p id="dialog-error" class="dialog-error" role="alert" hidden></p>'+content+'</div>';
  if (!dialog.open) dialog.showModal();
  if (mode==='drawer') dialog.scrollTop=0;
}
dialog.addEventListener('close',()=>{ if (trigger?.isConnected) trigger.focus(); });
dialog.addEventListener('click',event=>{ if(event.target===dialog) dialog.close(); });
const formActions = label => '<div class="form-actions"><button type="button" class="button" data-action="close">Cancel</button><button class="button primary">'+e(label)+'</button></div>';

function leadDrawer(id) {
  const lead=ctx.data.leads.find(item=>item.id===id);
  if (!lead) return;
  const qualification=qualify(lead,ctx.required);
  const notes=lead.notes.length?'<div class="dialog-section"><h3>Notes</h3><ul class="notes">'+lead.notes.map(note=>'<li>'+e(note)+'</li>').join('')+'</ul></div>':'';
  show(lead.name,lead.service+' · '+formatDate(lead.date,{day:'numeric',month:'short',year:'numeric'}),
    '<div class="lead-badges">'+gradeBadge(effectiveGrade(lead,ctx.required))+statusBadge(lead.status)+'</div><dl class="lead-fields"><div><dt>Email</dt><dd>'+e(lead.email)+'</dd></div><div><dt>Phone</dt><dd>'+e(lead.phone||'Not provided')+'</dd></div>'+
    (lead.company?'<div><dt>Company</dt><dd>'+e(lead.company)+'</dd></div>':'')+'<div><dt>Source</dt><dd>'+e(lead.source)+'</dd></div><div><dt>Origin page</dt><dd>'+e(lead.page)+'</dd></div></dl>'+
    '<section class="dialog-section"><h3>Message</h3><p>'+e(lead.message)+'</p></section><section class="dialog-section"><h3>Qualification explanation</h3><p>'+e(qualification.reason)+'</p><p>'+e(qualification.next)+'</p>'+(lead.override?'<small>Manually overridden · Rule result: '+e(qualification.grade)+'</small>':'<small>'+(demoMode?'Demonstration rule':'Workspace qualification rule')+'</small>')+'</section>'+
    (ctx.canWrite?'<form data-form="lead" data-id="'+e(id)+'" class="stack-form"><label>Status<span class="select-shell"><select name="status" data-control="lead-status">'+select(STATUSES,lead.status)+'</select>'+icon('down',14)+'</span></label>'+
    '<label>Qualification override<span class="select-shell"><select name="grade">'+select([['','Use workspace rule'],...GRADES],lead.override||'')+'</select>'+icon('down',14)+'</span></label>'+
    '<label id="sale-field" '+(lead.status==='Won'?'':'hidden')+'>Confirmed sale value ('+e(ctx.org.currency||'AUD')+', optional)<input type="number" name="saleValue" min="0" max="10000000" step=".01" value="'+e(lead.saleValue??'')+'"></label>'+
    (!demoMode?'<label>Outcome date<input type="date" name="outcomeDate" value="'+e(lead.outcomeDate)+'"></label>'+
      '<label>Outcome evidence<textarea name="outcomeEvidence" maxlength="500" rows="2">'+e(lead.outcomeEvidence)+'</textarea></label>':'')+
    '<label>Add a note<textarea name="note" maxlength="1000" rows="3" placeholder="Write an internal note"></textarea></label>'+
    (demoMode?notes:'')+formActions('Save enquiry')+'</form>':'')+
    (demoMode?'':notes),'drawer');
}
function requestDialog(kind) {
  if (!ctx.canWrite) return;
  const listing = demoMode ? null : ctx.data.services.find(item=>item.id===kind);
  const service = demoMode ? screens.upgrades[Number(kind)]?.[0] : listing?.name;
  show(service?'Enquire about '+service:'New support request',demoMode?'Saved locally in this demo workspace.':'Your request will be sent to Quack Studios.',
    '<form data-form="request" class="stack-form">'+(listing?'<input type="hidden" name="serviceId" value="'+e(listing.id)+'">':'')+'<label>Request type<span class="select-shell"><select name="type">'+select(service?['Service upgrade']:['Website change','Technical support','General request','Service upgrade'],service?'Service upgrade':'Website change')+'</select>'+icon('down',14)+'</span></label>'+
    '<label>Subject<input name="subject" required maxlength="100" value="'+e(service||'')+'"></label><label>Details<textarea name="details" required maxlength="2500" rows="5" placeholder="Tell us what you need"></textarea></label>'+
    (demoMode?'<label>Attachment reference (optional)<input name="attachment" type="file"><small>This demo records the filename only.</small></label>':'')+formActions('Create request')+'</form>');
}
function ticketDialog(id, orgId, admin = false) {
  const item=dataSource.requests(orgId).find(request=>request.id===id);
  if (!item) return;
  show(item.subject,item.type+' · '+new Date(item.createdAt).toLocaleDateString('en-AU',{timeZone:TIMEZONE}),
    '<div class="dialog-section">'+statusBadge(item.status)+'<p>'+e(item.details)+'</p>'+(item.attachment?'<small>Attachment reference: '+e(item.attachment)+'</small>':'')+'</div>'+
    (item.replies.length?'<div class="dialog-section"><h3>'+(demoMode?'Agency replies':'Request messages')+'</h3><ul class="notes">'+item.replies.map(reply=>'<li>'+e(reply)+'</li>').join('')+'</ul></div>':'')+
    (admin?'<form data-form="ticket" data-id="'+e(id)+'" data-org="'+e(orgId)+'" class="stack-form"><label>Status<span class="select-shell"><select name="status">'+select(['Submitted','In progress','Resolved'],item.status)+'</select>'+icon('down',14)+'</span></label>'+
    '<label>Agency reply<textarea name="reply" maxlength="1500" rows="4"></textarea></label>'+formActions('Update request')+'</form>':
      (!demoMode&&ctx.canWrite?'<form data-form="ticket" data-id="'+e(id)+'" class="stack-form"><label>Comment<textarea name="reply" maxlength="1500" required></textarea></label>'+formActions('Add comment')+'</form>':'')));
}
function setup(id) {
  if (id==='ghl') return !demoMode&&canOnboard()?crmSettings():route('crm');
  const [,name,description,,mode,details] = screens.integrations.find(item=>item[0]===id);
  if (!demoMode && id==='forms') {
    const operator=canOnboard();
    const sites=ctx.data.websites.map(site=>{
      const checked=site.lastTestAt?'Last signed test '+new Date(site.lastTestAt).toLocaleString('en-AU',{timeZone:ctx.org.timezone}):'Signed delivery test pending';
      return '<section class="dialog-section"><h3>'+e(site.domain)+'</h3>'+
        (operator?'<p>POST <code>/api/forms/'+e(site.id)+'/submissions</code></p>'+
          '<p>Organisation <code>'+e(ctx.org.id)+'</code> · Website <code>'+e(site.id)+'</code></p>'+
          '<p>'+e(checked)+'</p>'+button('Send signed test','website-test:'+site.id):'')+'</section>';
    }).join('');
    show(name,description,operator?
      '<div class="dialog-section"><p>Use <code>npm run website:key</code> on the portal host to provision a signing key for the client’s website server. Send a signed test here before handing over the workspace.</p>'+
      button('Register website','add-website','plus')+'</div>'+sites:sites||'<p>Quack Studios can register a website for this workspace.</p>');
    return;
  }
  if (!demoMode && ['ga4','gsc'].includes(id)) {
    const item=ctx.data.connections.find(connection=>connection.provider===id);
    const linked=item?.status==='connected'||item?.status==='error';
    const controls=item?.agencyManaged?(canOnboard()?button('Open agency setup','go:admin'):''):ctx.canAdmin?(item?
      button('Choose property','google-properties:'+id)+(linked?button('Sync reporting period','google-sync:'+id):'')+
      button('Disconnect','google-disconnect:'+id):
      button('Connect Google','google-start:'+id)):'';
    const last=item?.lastSyncedAt?'Last successful sync '+new Date(item.lastSyncedAt).toLocaleString('en-AU',{timeZone:ctx.org.timezone}):'No successful sync yet.';
    show(name,description,'<div class="dialog-section"><p>'+e(item?(item.agencyManaged?'Managed by Quack Studios · ':'')+last:'No Google account connected.')+'</p>'+
      (item?.errorCode?'<p>Last sync error · '+e(item.errorCode)+'</p>':'')+
      (!item?'<p>'+e(screens.googleSetup[id])+'</p>':'')+'<div class="form-actions">'+controls+'</div></div>');
    return;
  }
  const sample=!ctx.org.empty&&(mode==='demo'||(mode==='conditional'&&ctx.org.outcome));
  show(name,description,'<div class="dialog-section">'+badge(sample?'Demo dataset':'Disconnected',sample?'green':'muted')+'<p>'+e(details)+'</p><p>Live connections are unavailable in this release.</p></div>');
}
function onboarding() {
  if (!canOnboard()) return;
  show('Add a workspace',demoMode?'Create an empty demo workspace and add a website.':'Register a client organisation and its first website.',
    '<form class="stack-form" data-form="onboard"><label>Business name<input name="name" required maxlength="70"></label><label>Website URL<input name="domain" type="url" placeholder="https://example.com" required></label>'+
    '<label>Business type<span class="select-shell"><select name="kind">'+select(Object.entries(PROFILES).map(([key,value])=>[key,value.label]),'trade')+'</select>'+icon('down',14)+'</span></label>'+
    '<p class="form-note">'+(demoMode?'The new workspace starts without sample traffic or leads. Setup steps will be available in Settings & Integrations.':'Setup steps will be available in Settings & Integrations.')+'</p>'+formActions('Create workspace')+'</form>');
}
function assistant() {
  show('Ask about this period',screens.rangeLabel(ctx.range),
    '<div class="dialog-section"><p>Choose a question to view an answer calculated from the current workspace data.</p></div><div class="assistant-choices">'+
    button('Summarise performance','ask:summary')+button('Which enquiries need review?','ask:queue')+button('Where are qualified enquiries coming from?','ask:sources')+
    '</div><div id="answer" class="dialog-section" aria-live="polite"><small>Answers use workspace records and rules.</small></div>');
}
function answer(id) {
  const node=document.querySelector('#answer'), totals=ctx.totals;
  const queue=ctx.genuineLeads.filter(lead=>lead.status==='New');
  const groups=Object.entries(ctx.genuineLeads.filter(lead=>GRADES.slice(0,2).includes(effectiveGrade(lead,ctx.required))).reduce((out,lead)=>({...out,[lead.source]:(out[lead.source]||0)+1}),{})).sort((a,b)=>b[1]-a[1]);
  node.textContent = id==='summary' ? (totals.sessions==null?'Sessions are unavailable.':num(totals.sessions)+' sessions.')+' '+(totals.enquiries==null?'Enquiry data is unavailable.':num(totals.enquiries)+' genuine enquiries and '+num(totals.qualified)+' qualified enquiries in this period.') :
    id==='queue' ? queue.length ? queue.length+' genuine enquiries have New status. Open the inbox and choose New to review the submissions.' : 'No genuine enquiries are awaiting review.' :
    groups.length ? groups.map(([source,count])=>source+': '+count).join(' · ') : 'There are no qualified enquiries in this period.';
}
function csv(name, rows) {
  const safe = value => {
    let text = String(value ?? '');
    if (/^\s*[=+@-]|^[\t\r\n]/.test(text)) text = "'" + text;
    return '"'+text.replaceAll('"','""')+'"';
  };
  const url=URL.createObjectURL(new Blob([rows.map(row=>row.map(safe).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
  Object.assign(document.createElement('a'),{href:url, download:'quack-'+ctx.org.id+'-'+name+'-'+ctx.range.end+'.csv'}).click();
  setTimeout(()=>URL.revokeObjectURL(url),1500);
  flash('CSV exported.');
}
function audit(org,action,target) {
  try { dataSource.audit(org,action,target); }
  catch { flash('Change saved, but the demo activity log could not be updated.'); }
}
function setting(key,value) {
  state[key]=value;
  try { dataSource.setPreference(key,value); } catch { flash('Your browser could not save this preference.'); }
}
async function switchOrg(id, preview=false, destination='overview') {
  if (!demoMode) {
    state.filters=blankFilters();
    state.pageNumber=1;
    await loadPortal(id,destination);
    return;
  }
  setting('orgId',id);
  state.preview=preview;
  state.filters=blankFilters();
  state.pageNumber=1;
  route(destination);
}
document.addEventListener('click',async event=>{
  const target=event.target.closest('[data-action]');
  if (!target) return;
  const [action,id,extra]=target.dataset.action.split(':');
  try {
    switch(action) {
      case 'menu': state.mobile=!state.mobile; render(); document.querySelector(state.mobile?'.sidebar .brand':'.menu-button')?.focus(); break;
      case 'theme': {
        const next=state.theme==='dark'?'light':'dark';
        if (demoMode) setting('theme',next);
        else { await dataSource.setPreference('theme',next); state.theme=next; }
        theme(); render(); document.querySelector('.theme-button')?.focus(); break;
      }
      case 'account': accountDialog(); break;
      case 'sign-out': await signOut(); break;
      case 'recover': authPage('recover'); break;
      case 'sign-in': pendingVerification=undefined; authPage('sign-in'); break;
      case 'cancel-password': await signOut(); break;
      case 'show-passwords': {
        const fields=target.closest('form').querySelectorAll('input[autocomplete="new-password"]');
        const visible=target.getAttribute('aria-pressed')==='true';
        for (const field of fields) field.type=visible?'password':'text';
        target.setAttribute('aria-pressed',String(!visible));
        break;
      }
      case 'retry': await boot(); break;
      case 'verify': await verify(); break;
      case 'open-invitation': await openInvitation(target); break;
      case 'leave-invitation': pendingInvite=undefined; await boot(); break;
      case 'invite-switch-account': await signOut('Sign in with the email address that received the invitation.'); break;
      case 'members': await membersDialog(); break;
      case 'onboarding-ready': show('Mark workspace ready',ctx.org.name,markReadyForm()); break;
      case 'invitation-resend': case 'invitation-revoke':
        show(action==='invitation-revoke'?'Revoke invitation':'Resend invitation',ctx.org.name,
          '<form class="stack-form" data-form="'+action+'" data-id="'+e(id)+'"><p>The previous invitation link will stop working.</p>'+
          formActions(action==='invitation-revoke'?'Revoke invitation':'Resend invitation')+'</form>');
        break;
      case 'member-role': memberRoleDialog(id,extra); break;
      case 'project': projectDialog(id); break;
      case 'org-settings': organisationDialog(); break;
      case 'entitlement': entitlementDialog(id); break;
      case 'add-website':
        show('Register website',ctx.org.name,'<form class="stack-form" data-form="add-website"><label>Website URL<input type="url" name="domain" required></label>'+formActions('Register website')+'</form>');
        break;
      case 'remove-member':
        show('Remove workspace member','This user will lose access to this workspace.',
          '<form class="stack-form" data-form="remove-member" data-id="'+e(id)+'">'+formActions('Remove member')+'</form>');
        break;
      case 'agency-account': await agencyGoogleDialog(); break;
      case 'agency-google': await agencyGoogleDialog(id); break;
      case 'agency-properties': await agencyProperties(id); break;
      case 'agency-start': {
        const result=await dataSource.agencyGoogle(ctx.org.id,'/start','POST');
        location.assign(result.url); break;
      }
      case 'agency-unlink': case 'agency-revoke': {
        const revoke=action==='agency-revoke';
        show(revoke?'Revoke agency Google access':'Unlink this property',
          revoke?'This removes agency-managed Google reports from all assigned workspaces.':'This removes the cached reports for this property from the workspace.',
          '<form class="stack-form" data-form="'+action+'" data-id="'+e(id)+'">'+formActions(revoke?'Revoke access':'Unlink property')+'</form>');
        break;
      }
      case 'website-test': {
        show('Test website delivery',ctx.org.name,'<form class="stack-form" data-form="website-test" data-id="'+e(id)+'">'+
          '<p>The portal will sign and validate a synthetic submission. The result appears in onboarding and leaves the enquiry inbox unchanged.</p>'+
          formActions('Run delivery test')+'</form>');
        break;
      }
      case 'insight-interpret': {
        const item=ctx.insights.find(entry=>entry.id===id);
        show('Suggested next step',item.title,'<p role="status">Preparing a recommendation…</p>');
        const recommendation=await dataSource.interpret(ctx.org.id,id,ctx.range);
        if (dialog.open) show('Suggested next step',recommendation.mode==='ai'?'AI-selected recommendation':'Rule-based recommendation',
          '<div class="dialog-section"><p>'+e(recommendation.recommendation)+'</p></div>');
        break;
      }
      case 'insight-dismiss': case 'insight-review':
        await dataSource.feedback(ctx.org.id,{ insight:id,periodEnd:ctx.range.end,state:action==='insight-dismiss'?'dismissed':'reviewed' });
        await loadPortal(ctx.org.id,currentRoute());
        flash(action==='insight-dismiss'?'Insight dismissed.':'Insight marked as reviewed.');
        break;
      case 'close': dialog.close(); break;
      case 'go': if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return; event.preventDefault(); if (dialog.open) dialog.close(); route(id); break;
      case 'page': state.pageNumber=Number(id); refreshResults(); document.querySelector('.table-link, .search input')?.focus(); break;
      case 'clear-queue': state.filters=blankFilters(); state.pageNumber=1; render(); break;
      case 'lead': leadDrawer(id); break;
      case 'request': requestDialog(); break;
      case 'upgrade': requestDialog(id); break;
      case 'ticket': ticketDialog(id,ctx.org.id); break;
      case 'admin-ticket': ticketDialog(extra,id,true); break;
      case 'onboard': onboarding(); break;
      case 'integration': await setup(id); break;
      case 'crm-manage': await crmSettings(); break;
      case 'crm-tab':
        Object.assign(crmView,{tab:id,filters:{page:1},key:''}); render(); break;
      case 'crm-retry':
        crmView.key=''; render(); break;
      case 'crm-page':
        crmView.filters.page+=id==='next'?1:-1; render(); break;
      case 'crm-contact': await crmContact(id); break;
      case 'audit-page':
        auditView.page+=id==='next'?1:-1; render(); break;
      case 'audit-refresh':
        auditView.key=''; render(); break;
      case 'crm-disconnect':
        show('Disconnect CRM',ctx.org.name,'<form class="stack-form" data-form="crm-disconnect"><p>The Portal will remove the saved connection and cached CRM data.</p>'+
          formActions('Disconnect CRM')+'</form>'); break;
      case 'crm-sync':
        target.disabled=true;
        try { await api(crmPath(ctx.org.id)+'/sync',{method:'POST'}); flash('CRM snapshot updated.'); }
        finally { crmView.key=''; if(currentRoute()==='crm') render(); await crmSettings(); }
        break;
      case 'google-start': {
        const result=await dataSource.google(ctx.org.id,id,'start','POST');
        location.assign(result.url); break;
      }
      case 'google-properties': await googleProperties(id); break;
      case 'google-sync':
        show('Sync reporting period',screens.rangeLabel(ctx.range),
          '<form class="stack-form" data-form="google-sync" data-id="'+e(id)+'">'+formActions('Sync current and prior periods')+'</form>');
        break;
      case 'google-disconnect':
        show('Disconnect Google','This will remove this connection’s cached reports.',
          '<form class="stack-form" data-form="google-disconnect" data-id="'+e(id)+'">'+formActions('Disconnect')+'</form>');
        break;
      case 'assistant': assistant(); break;
      case 'ask': answer(id); break;
      case 'metric': {
        const metric=METRICS[id];
        show(metric.label,(demoMode?metric.source:screens.metricSources[id]),'<div class="dialog-section"><p>'+e(demoMode?metric.definition:screens.metricDefinitions[id]||metric.definition)+'</p><p>Comparison window: '+e(screens.rangeLabel(ctx.before))+'.</p></div>');
        break;
      }
      case 'insight': {
        const item=ctx.insights.find(insight=>insight.id===id);
        if (!item) break;
        if (id==='backlog') {
          state.filters={...blankFilters(),status:'New',aged:offset(ctx.range.end,-2)};
          state.pageNumber=1;
        }
        route(item.destination);
        break;
      }
      case 'preview': if (demoMode) audit(id,'Workspace preview opened','Agency admin'); await switchOrg(id,demoMode); break;
      case 'exit-preview': state.preview=false; route('admin'); break;
      case 'export': csv('performance',[['Metric','Selected period','Previous period','Source'], ...Object.entries(METRICS).map(([key,metric])=>[metric.label,ctx.totals[key],ctx.previous[key],demoMode?metric.source:screens.metricSources[key]]),['Period',screens.rangeLabel(ctx.range),screens.rangeLabel(ctx.before),demoMode?'Demo data':'Workspace records']]); break;
      case 'export-leads': csv('enquiries',[['Name','Email','Service','Source','Qualification','Status','Date'],...screens.filteredLeads(ctx).map(lead=>[lead.name,lead.email,lead.service,lead.source,effectiveGrade(lead,ctx.required),lead.status,lead.date])]); break;
    }
  } catch(error) { flash(error.message||'The action could not be completed.'); }
});
document.addEventListener('change',async event=>{
  const control=event.target.dataset.control;
  if (!control) return;
  const value=event.target.value;
  if (control==='org') {
    state.mobile=false;
    const route=currentRoute();
    return switchOrg(value,false,['admin','approved-reports','audit-desk'].includes(route)?route:'overview');
  }
  if (control==='lead-status') { document.querySelector('#sale-field').hidden=value!=='Won'; return; }
  if (control==='days') {
    state.days=Number(value);
    state.filters.aged='';
    state.pageNumber=1;
    if (!demoMode) { await loadPortal(ctx.org.id,currentRoute()); return; }
  }
  if (control==='metric') state.metric=value;
  if (control.startsWith('filter:')) {
    state.filters[control.split(':')[1]]=value;
    state.pageNumber=1;
    refreshResults();
    return;
  }
  render();
  document.querySelector('[data-control="'+control+'"]')?.focus();
});
document.addEventListener('input',event=>{
  if (event.target.dataset.control!=='search') return;
  state.filters.search=event.target.value;
  state.pageNumber=1;
  refreshResults();
});
document.addEventListener('submit',async event=>{
  const form=event.target, kind=form.dataset.form;
  if (!kind) return;
  event.preventDefault();
  const fields=new FormData(form);
  const orgId=ctx?.org.id;
  const get=name=>String(fields.get(name)||'').trim();
  if (form.dataset.saving) return;
  form.dataset.saving='true';
  const submit=form.querySelector('button:not([type]),button[type="submit"]');
  const authError=form.querySelector('[data-auth-error]');
  const label=submit?.textContent;
  if (submit) submit.disabled=true;
  if (authError) {
    authError.textContent='';
    submit.textContent={recover:'Sending email…',password:'Saving password…','sign-in':'Signing in…'}[kind];
    form.setAttribute('aria-busy','true');
  }
  try {
    if (!demoMode && await submitPortal(kind,form,get)) return;
    if (kind==='lead') {
      const lead=ctx.data.leads.find(item=>item.id===form.dataset.id);
      const status=get('status'), grade=get('grade'), note=get('note');
      const amount=status==='Won' && get('saleValue')!=='' ? Number(get('saleValue')) : null;
      dataSource.saveLead(orgId,lead.id,{status,override:grade,saleValue:amount,notes:note?[...lead.notes,note]:lead.notes});
      audit(orgId,grade!==lead.override&&grade?'Qualification overridden':'Enquiry updated',lead.name);
      flash('Enquiry saved.');
    }
    if (kind==='profile') {
      if (!get('required')) throw new Error('Enter a required detail.');
      dataSource.saveProfile(orgId,{required:get('required'),reviewThreshold:Number(get('reviewThreshold')),minSource:Number(get('minSource'))});
      audit(orgId,'Qualification settings updated','Workspace rules');
      flash('Workspace rules saved.');
    }
    if (kind==='request') {
      if (!get('subject') || !get('details')) throw new Error('Enter a subject and request details.');
      dataSource.request(orgId,{type:get('type'),subject:get('subject'),details:get('details'),attachment:fields.get('attachment')?.name||''});
      audit(orgId,'Request created',get('subject'));
      flash('Request saved to Projects & Requests.');
      dialog.close();
      return route('projects');
    }
    if (kind==='ticket') {
      const targetOrg=form.dataset.org;
      const item=dataSource.requests(targetOrg).find(request=>request.id===form.dataset.id);
      dataSource.updateRequest(targetOrg,item.id,{status:get('status'),replies:get('reply')?[...item.replies,get('reply')]:item.replies});
      audit(targetOrg,'Agency request updated',item.subject);
      flash('Request updated.');
    }
    if (kind==='onboard') {
      if (!get('name')) throw new Error('Enter a business name.');
      const url=new URL(get('domain'));
      if (!['https:','http:'].includes(url.protocol) || !url.hostname.includes('.')) throw new Error('Enter a valid HTTP or HTTPS website URL.');
      const id=dataSource.onboard({name:get('name'),domain:url.hostname,kind:get('kind')});
      audit(id,'Demo workspace created',get('name'));
      dialog.close();
      flash('Workspace created.');
      return switchOrg(id,false,'settings');
    }
    const hadDialog=dialog.open;
    if (hadDialog) dialog.close();
    render();
    if (kind==='lead') document.querySelector('[data-action="lead:'+form.dataset.id+'"]')?.focus();
    if (kind==='ticket') document.querySelector('[data-action="admin-ticket:'+form.dataset.org+':'+form.dataset.id+'"]')?.focus();
    if (kind==='profile') document.querySelector('[data-form="profile"] button')?.focus();
  } catch(error) {
    const message=error.message||'The change could not be saved.';
    const errorBox=dialog.open && dialog.querySelector('#dialog-error');
    if (errorBox) {
      errorBox.textContent=message;
      errorBox.hidden=false;
      errorBox.scrollIntoView({block:'nearest'});
    } else if (authError) authError.textContent=message;
    else flash(message);
  } finally {
    delete form.dataset.saving;
    if (submit) { submit.disabled=false; if (authError) submit.textContent=label; }
    form.removeAttribute('aria-busy');
  }
});
document.addEventListener('keydown',event=>{
  if (event.key !== 'Escape' || dialog.open || !state.mobile) return;
  state.mobile=false;
  render();
  document.querySelector('.menu-button')?.focus();
});
mobileLayout.addEventListener('change',event=>{
  if (!event.matches && state.mobile) {
    state.mobile=false;
    render();
  }
});
function authPage(mode = 'sign-in', message = '') {
  stopPolling();
  Object.assign(crmView,{org:null,attempt:null,key:'',tab:'overview',filters:{page:1},loading:false,result:null,error:''});
  Object.assign(auditView,{key:'',attempt:null,page:1,filters:{},loading:false,result:null,error:''});
  realtime=undefined;
  syncIssues=undefined;
  releaseChart();
  ctx=undefined;
  document.title='Quack Portal';
  const activation=mode==='activate-invitation';
  const password=mode==='password'||activation;
  const recover=mode==='recover';
  const label=activation?'Set your portal password':password?'Set new password':recover?'Forgot password':'Sign in';
  const submit=activation?'Activate my portal':password?'Save password':recover?'Send reset email':'Sign in';
  app.innerHTML='<main id="main" class="portal-entry"><section class="panel portal-entry-panel">'+
    '<div class="brand"><img src="./mark.svg" width="35" height="35" alt=""><span>Quack Portal</span></div>'+
    '<h1>'+label+'</h1><p role="status">'+e(message)+'</p>'+
    '<form class="stack-form" data-form="'+mode+'">'+
    (password?'':'<label>Email<input type="email" name="email" autocomplete="username" required></label>')+
    (password?'<label>New password<input type="password" name="password" autocomplete="new-password" minlength="12" maxlength="128" aria-describedby="password-requirements" required></label>'+
      '<small id="password-requirements" class="auth-help">Use 12 to 128 characters.</small>'+
      '<label>Confirm new password<input type="password" name="confirmation" autocomplete="new-password" minlength="12" maxlength="128" required></label>'+
      '<button class="text-button auth-toggle" type="button" data-action="show-passwords" aria-pressed="false">Show passwords</button>':
      recover?'':'<label>Password<input type="password" name="password" autocomplete="current-password" required></label>')+
    '<p class="dialog-error" role="alert" data-auth-error></p><button type="submit" class="button primary">'+submit+'</button></form>'+
    (activation?button('Cancel','leave-invitation'):recover?button('Back to sign in','sign-in'):
      password?button('Back to sign in','cancel-password'):button('Forgot password?','recover'))+'</section></main>';
  app.querySelector('input')?.focus();
}
function portalMessage(title,message,actions='') {
  stopPolling();
  app.innerHTML='<main id="main" class="portal-entry"><section class="panel portal-entry-panel">'+
    '<h1>'+e(title)+'</h1><p role="status">'+e(message)+'</p>'+actions+'</section></main>';
}
async function loadPortal(id,destination) {
  if (loading) return;
  loading=true;
  releaseChart();
  ctx=undefined;
  state.orgId=id;
  if (dialog.open) dialog.close();
  stopPolling();
  app.innerHTML='<main id="main" class="portal-entry"><section class="panel portal-entry-panel">'+
    '<div class="workspace-loading" role="status"><span class="workspace-spinner" aria-hidden="true"></span>'+
    '<h1>Syncing records</h1></div></section></main>';
  try {
    await dataSource.load(id,state.days);
    loading=false;
    state.mobile=false;
    if (currentRoute()===destination) render();
    else location.hash=destination;
  } catch (error) {
    loading=false;
    if (error.status===401) { dataSource.clear(); authPage('sign-in',error.message); }
    else portalMessage('Workspace unavailable',error.message,button('Retry','retry')+button('Sign out','sign-out'));
  }
}
async function boot() {
  try {
    const hash=location.hash.slice(1);
    if (hash.startsWith('invite=')) {
      const [id,token]=hash.slice(7).split('.');
      pendingInvite={ id,token };
      history.replaceState(null,'',location.pathname);
      portalMessage('Your client portal is ready','Continue to activate or join your workspace.',
        button('Continue','open-invitation',undefined,true));
      return;
    }
    if (hash.startsWith('google=')) {
      const result=new URLSearchParams(hash.slice(7));
      pendingGoogle={code:result.get('code'),state:result.get('state')};
      history.replaceState(null,'',location.pathname+'#settings');
    } else if (hash==='google-error') {
      history.replaceState(null,'',location.pathname+'#settings');
      flash('Google authorisation was cancelled or could not be completed.');
    }
    const params=new URLSearchParams(location.search);
    const link=hash.startsWith('auth=')?new URLSearchParams(hash.slice(5)):params;
    const type=link.get('type'), token=link.get('token_hash');
    if (token && ['invite','recovery'].includes(type)) {
      pendingVerification={ token,type };
      history.replaceState(null,'',location.pathname);
    }
    if (pendingVerification) {
      portalMessage('Confirm email link','Continue to verify this link and set your password.',button('Continue','verify'));
      return;
    }
    const legacy=new URLSearchParams(hash);
    if (hash.startsWith('auth=')||params.has('token_hash')||params.has('code')||params.has('error_code')||
        legacy.has('access_token')||legacy.has('refresh_token')||legacy.has('error')) {
      history.replaceState(null,'',location.pathname);
      authPage('recover','This email link cannot set a password. Request a fresh password reset link.');
      return;
    }
    if (hash==='set-password') {
      try {
        await api('/auth/recovery-session',{retry:false});
        authPage('password');
      } catch (error) {
        if (error.status!==401) throw error;
        history.replaceState(null,'',location.pathname);
        authPage('recover',error.message);
      }
      return;
    }
    const account=await dataSource.loadAccount();
    if (pendingInvite) {
      try {
        const result=await api('/invitations/accept',{ method:'POST',body:pendingInvite });
        await openInvitedWorkspace(result.id);
        return;
      } catch (error) {
        if (error.status===401) throw error;
        if (error.code==='invite_account_mismatch') portalMessage('Use the invited account',error.message,
          button('Use a different account','invite-switch-account')+button('Cancel','leave-invitation'));
        else invitationProblem(error);
        return;
      }
    }
    if (pendingGoogle) {
      const request=pendingGoogle;
      pendingGoogle=undefined;
      try {
        const agency=request.state?.startsWith('agency.');
        const linked=await api(agency?'/agency/google/complete':'/google/complete',{method:'POST',body:request});
        const destination=agency?'admin':'settings';
        state.orgId=linked.org;
        history.replaceState(null,'',location.pathname+'#'+destination);
        await loadPortal(linked.org,destination);
        if (ctx) await (agency?agencyGoogleDialog():googleProperties(linked.provider));
        return;
      } catch (error) {
        flash(error.message);
      }
    }
    state.theme=account.theme;
    theme();
    const available=dataSource.organisations();
    const reportOrg=/^#approved-reports\/([\da-f-]{36})$/i.exec(location.hash)?.[1];
    const selected=available.find(item=>item.id===reportOrg)||available.find(item=>item.id===state.orgId)||available[0];
    if (selected) await loadPortal(selected.id,currentRoute());
    else portalMessage('No workspaces yet',account.agency==='agency_admin'?'Create your first client workspace.':'Ask your organisation administrator for an invitation.',
      (isAgency()?'<a class="button" href="/agency/audits">Agency audit desk</a>':'')+
      (canOnboard()?button('Add workspace','onboard','plus',true):'')+button('Sign out','sign-out'));
  } catch (error) {
    if (error.status===401) authPage('sign-in',pendingInvite?'Sign in with the invited email address.':'');
    else portalMessage('Quack Portal is unavailable',error.message,button('Retry','retry'));
  }
}
async function openInvitedWorkspace(id) {
  pendingInvite=undefined;
  state.filters=blankFilters();
  state.pageNumber=1;
  const account=await dataSource.loadAccount();
  state.theme=account.theme;
  theme();
  await loadPortal(id,'overview');
}
function invitationProblem(error) {
  if (error.status===400||error.status===404) {
    pendingInvite=undefined;
    portalMessage('Invitation unavailable','This link may have expired, been used or been revoked. Contact Quack Studios for a new invitation.',
      button('Continue to Quack Portal','leave-invitation'));
  } else {
    portalMessage('Could not open invitation',error.message,
      button('Try again','open-invitation')+button('Cancel','leave-invitation'));
  }
}
async function openInvitation(control) {
  if (!pendingInvite||control.disabled) return;
  control.disabled=true;
  try {
    const {needsPassword}=await api('/invitations/inspect',{method:'POST',body:pendingInvite,retry:false});
    if (needsPassword) authPage('activate-invitation','Choose a password to unlock your workspace.');
    else await boot();
  } catch (error) { invitationProblem(error); }
}
async function verify() {
  if (!pendingVerification) return;
  const control=app.querySelector('[data-action="verify"]');
  if (control?.disabled) return;
  if (control) { control.disabled=true; control.textContent='Verifying…'; }
  try {
    await api('/auth/verify',{method:'POST',body:pendingVerification,retry:false});
    pendingVerification=undefined;
    dataSource.clear();
    history.replaceState(null,'',location.pathname+'#set-password');
    authPage('password');
  } catch (error) {
    if (error.status===401||error.status===400) {
      pendingVerification=undefined;
      authPage('recover','This password link has expired or already been used. Request a new link.');
    } else portalMessage('Could not verify your email link',error.message,button('Try again','verify')+button('Back to sign in','sign-in'));
  }
}
async function signOut(message='') {
  try {
    await api('/auth/sign-out',{ method:'POST',retry:false });
  } finally {
    if (dialog.open) dialog.close();
    dataSource.clear();
    state.orgId=undefined;
    if (location.hash==='#set-password') history.replaceState(null,'',location.pathname);
    authPage('sign-in',message);
  }
}
function accountDialog() {
  show('Account settings',dataSource.account.user.email,
    '<form class="stack-form" data-form="account-password"><label>New password<input type="password" name="password" autocomplete="new-password" minlength="12" required></label>'+formActions('Change password')+'</form>');
}
function markReadyForm(returnToInvitations=false) {
  return '<form class="stack-form" data-form="onboarding-ready"'+(returnToInvitations?' data-return="invitations"':'')+'>'+
    '<p>Review the workspace setup before marking it ready. Google connections and the form delivery test are optional. You choose when to send the invitation.</p>'+
    formActions('Mark ready')+'</form>';
}
async function membersDialog() {
  const org=ctx.org.id;
  const [members,access]=await Promise.all([dataSource.members(org),dataSource.invitations(org)]);
  if (ctx?.org.id!==org) return;
  const agency=canOnboard(), owner=ctx.org.role==='owner';
  const roles=agency||owner?['member','viewer','admin','owner']:['member','viewer'];
  const rows=members.map(member=>'<li>'+e(member.userId)+' · '+e(member.role)+
    (member.userId!==dataSource.account.user.id&&member.role!=='owner'&&roles.includes(member.role)?
      ' '+button('Change role','member-role:'+member.userId+':'+member.role)+' '+button('Remove','remove-member:'+member.userId):'')+'</li>').join('');
  const deliveries={manual:'Manual link',sending:'Sending',sent:'Accepted by email provider',failed:'Delivery failed'};
  const deliveryIssues={
    rate_limited:'Email provider rate limit. Wait before retrying.',
    quota_exceeded:'Resend email quota exceeded.',
    sender_rejected:'Resend rejected the sender. Check the verified sending domain.',
    credentials_rejected:'Resend rejected the sending API key or its permissions.',
    request_rejected:'Resend rejected the invitation request.',
    transport_error:'Could not reach the email provider.',
    provider_response:'Email provider returned an unexpected response.',
    unavailable:'Email provider unavailable or failure details were not recorded.'
  };
  const invitations=access.invitations.map(invite=>{
    const manage=roles.includes(invite.role)&&['Pending','Expired'].includes(invite.status);
    const delivery=deliveryIssues[invite.deliveryError]||deliveries[invite.delivery];
    const attempt=invite.lastAttemptAt?new Date(invite.lastAttemptAt).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}):'';
    return '<li><strong>'+e(invite.name||invite.email)+'</strong> · '+e(invite.role)+' · '+e(invite.status)+
      (invite.name?'<br>'+e(invite.email):'')+'<br><span>'+e(delivery)+'</span>'+
      (attempt?'<br><small>Last email attempt '+e(attempt)+'</small>':'')+
      (manage?'<div class="form-actions">'+
        (access.emailAvailable?button('Resend','invitation-resend:'+invite.id):'')+
        button('Revoke','invitation-revoke:'+invite.id)+'</div>':'')+'</li>';
  }).join('');
  const form=access.state==='Draft'?
    (agency&&access.hasWebsite?markReadyForm(true):'<p>Register an enabled website before marking this workspace ready.</p>'):
    '<form class="stack-form" data-form="'+(access.emailAvailable?'invitation-send':'invite')+'">'+
    (access.emailAvailable?'<label>Client name<input name="name" required maxlength="100" autocomplete="off"></label>':
      '<p>'+ (access.emailConfiguration==='invalid_sender'?'The invitation sender must be a plain email address.':
        'Invitation email configuration is incomplete.')+' You can create a manual link for someone with an existing portal account.</p>')+
    '<label>Email<input name="email" type="email" required maxlength="254" autocomplete="off"></label><label>Role<select name="role">'+
    select(roles,'member')+'</select></label>'+formActions(access.emailAvailable?'Send invitation':'Create manual link')+'</form>';
  show('Workspace access',ctx.org.name+' · '+access.state,
    form+'<div class="dialog-section"><h3>Invitations</h3>'+(invitations?'<ul class="notes">'+invitations+'</ul>':'<p>No invitations yet.</p>')+
    '<h3>Members</h3>'+(rows?'<ul class="notes">'+rows+'</ul>':'<p>No client members yet.</p>')+'</div>');
}
async function googleProperties(provider) {
  const org=ctx.org.id;
  const properties=await dataSource.google(org,provider,'properties');
  if (ctx?.org.id!==org) return;
  show('Choose a reporting property','Only properties available to the connected Google account are listed.',
    properties.length?'<form class="stack-form" data-form="google-property" data-id="'+e(provider)+'"><label>Property<select name="property">'+
    select(properties.map(item=>[item.id,item.name]),'')+'</select></label>'+formActions('Link property')+'</form>':
    '<p>Google returned no reporting properties for this account.</p>');
}
function memberRoleDialog(id,role) {
  const roles=canOnboard()||ctx.org.role==='owner'?['member','viewer','admin']:['member','viewer'];
  show('Change member role',ctx.org.name,'<form class="stack-form" data-form="member-role" data-id="'+e(id)+'"><label>Role<select name="role">'+
    select(roles,role)+'</select></label>'+formActions('Save role')+'</form>');
}
function organisationDialog() {
  const org=ctx.org;
  show('Workspace settings',org.name,
    '<form class="stack-form" data-form="org-settings"><label>Business name<input name="name" maxlength="70" required value="'+e(org.name)+'"></label>'+
    '<label>Business type<select name="kind">'+select(Object.entries(PROFILES).map(([key,value])=>[key,value.label]),org.kind)+'</select></label>'+
    '<label>Reporting time zone<input name="timezone" required value="'+e(org.timezone)+'"></label>'+
    '<label>Currency code<input name="currency" pattern="[A-Z]{3}" required value="'+e(org.currency)+'"></label>'+formActions('Save settings')+'</form>');
}
function projectDialog(id) {
  const project=ctx.data.projects.find(item=>item.id===id);
  show(project?'Edit project':'Add project',ctx.org.name,
    '<form class="stack-form" data-form="project" data-id="'+e(id||crypto.randomUUID())+'"><label>Project name<input name="name" maxlength="100" required value="'+e(project?.title)+'"></label>'+
    '<label>Summary<textarea name="description" maxlength="2500" required>'+e(project?.description)+'</textarea></label>'+
    '<label>Status<select name="status">'+select(['Planned','In progress','Complete'],project?.stage||'Planned')+'</select></label>'+
    '<label>Milestones<textarea name="milestones" rows="5" maxlength="3100" placeholder="One milestone per line. Prefix completed items with ✓.">'+
    e(project?.steps.map(step=>(step.complete?'✓ ':'')+step.name).join('\n'))+'</textarea></label>'+formActions('Save project')+'</form>');
}
function entitlementDialog(id) {
  const service=ctx.data.services.find(item=>item.id===id);
  if (!service) return;
  show('Manage service',service.name,'<form class="stack-form" data-form="entitlement" data-id="'+e(id)+'"><label>Status<select name="status">'+
    select(['Active','Paused'],service.status||'Active')+'</select></label>'+formActions('Save service')+'</form>');
}
async function agencyGoogleDialog(provider) {
  const org=ctx.org.id;
  const status=await dataSource.agencyGoogle(org);
  if (ctx?.org.id!==org) return;
  const item=ctx.data.connections.find(connection=>connection.provider===provider);
  const title=provider==='ga4'?'Google Analytics 4':provider==='gsc'?'Search Console':'Agency Google account';
  const accountActions=!status.configured?'':status.connectedAt?
    (provider?'':button('Revoke agency Google access','agency-revoke')):
    button('Connect agency Google account','agency-start','plus',true);
  const propertyActions=!provider?'':item&&!item.agencyManaged?
    button('Open workspace connection','integration:'+provider):
    (status.connectedAt?button('Choose authorised property','agency-properties:'+provider):'')+
    (item?.agencyManaged?button('Sync reporting period','google-sync:'+provider)+button('Unlink property','agency-unlink:'+provider):'');
  const message=!status.configured?'Agency OAuth settings are pending.':
    status.connectedAt?'Agency Google account connected.':'Connect the agency Google account with read-only reporting access.';
  show(title,ctx.org.name,'<div class="dialog-section"><p>'+e(message)+'</p>'+
    (provider?'<p>'+e(screens.googleSetup[provider])+'</p>':'')+
    (item?.propertyId?'<p>Assigned property · '+e(item.propertyId)+'</p>':'')+
    (item?.errorCode?'<p>Last sync error · '+e(item.errorCode)+'</p>':'')+
    '<div class="form-actions">'+accountActions+propertyActions+'</div></div>');
}
async function agencyProperties(provider) {
  const org=ctx.org.id;
  const properties=await dataSource.agencyGoogle(org,'/'+provider+'/properties');
  if (ctx?.org.id!==org) return;
  show('Assign a Google property',ctx.org.name+' · '+(ctx.org.domain||'Website pending'),
    properties.length?'<form class="stack-form" data-form="agency-property" data-id="'+e(provider)+'">'+
    '<label>Authorised property<select name="property" required>'+select([['','Select a property'],...properties.map(item=>[item.id,item.name+' · '+item.id])],'')+
    '</select></label><p>Confirm the selected property reports only on this client’s website before assigning it.</p>'+formActions('Assign to workspace')+'</form>':
    '<p>'+e(screens.googleSetup[provider])+'</p>');
}
async function submitPortal(kind,form,get) {
  const org=ctx?.org.id;
  switch (kind) {
    case 'audit-filters':
      auditView.filters=Object.fromEntries([...new FormData(form)].filter(([,value])=>value));
      auditView.page=1;
      render();
      return true;
    case 'crm-filters':
      crmView.filters={page:1,...Object.fromEntries([...new FormData(form)].filter(([,value])=>value))};
      render();
      return true;
    case 'crm-connect':
      await api(crmPath(org)+'/connect',{method:'POST',body:{provider:get('provider'),accountId:get('accountId')}});
      break;
    case 'crm-settings':
      await api(crmPath(org)+'/settings',{method:'PUT',body:{clientAccess:form.elements.clientAccess.checked,
        mapping:get('pipelineId')?{pipelineId:get('pipelineId'),requestedStageId:get('requestedStageId'),sentStageId:get('sentStageId'),
          preparationStageId:get('preparationStageId')||undefined}:null}});
      break;
    case 'crm-disconnect':
      await api(crmPath(org)+'/settings',{method:'DELETE'});
      break;
    case 'sign-in':
      await api('/auth/sign-in',{ method:'POST',body:{ email:get('email'),password:new FormData(form).get('password') },retry:false });
      await boot(); return true;
    case 'recover':
      await api('/auth/recover',{ method:'POST',body:{ email:get('email') },retry:false });
      portalMessage('Check your email','If this address is eligible, we’ll send a password reset link. If it doesn’t arrive, check spam and wait before retrying. If email delivery is still unavailable, contact Quack Studios.',button('Back to sign in','sign-in'));
      return true;
    case 'password': case 'activate-invitation': {
      const fields=new FormData(form);
      const password=fields.get('password');
      if (password!==fields.get('confirmation')) {
        form.elements.confirmation.focus();
        throw new Error('The passwords do not match.');
      }
      if (kind==='activate-invitation') {
        try {
          const {id}=await api('/invitations/activate',{method:'POST',body:{...pendingInvite,password},retry:false});
          await openInvitedWorkspace(id);
        } catch (error) {
          if (error.code==='invite_sign_in') authPage('sign-in',error.message);
          else if (error.status===404) invitationProblem(error);
          else throw error;
        }
        return true;
      }
      try { await api('/auth/recovery-password',{method:'PUT',body:{password},retry:false}); }
      catch (error) {
        if (error.status!==401) throw error;
        history.replaceState(null,'',location.pathname);
        authPage('recover','Your password session has expired. Request a new link.');
        return true;
      }
      history.replaceState(null,'',location.pathname);
      authPage('sign-in','Password saved. Sign in with your new password.');
      return true;
    }
    case 'account-password':
      await api('/auth/password',{ method:'PUT',body:{ password:new FormData(form).get('password') } });
      if (dialog.open) dialog.close();
      flash('Password saved.');
      return true;
    case 'lead':
      await dataSource.saveLead(org,form.dataset.id,{ status:get('status'),override:get('grade')||null,
        saleValue:get('status')==='Won'&&get('saleValue')!==''?Number(get('saleValue')):null,outcomeDate:get('outcomeDate')||undefined,
        outcomeEvidence:get('outcomeEvidence')||null,note:get('note')||undefined });
      break;
    case 'profile':
      await dataSource.saveProfile(org,{ required:get('required'),reviewThreshold:Number(get('reviewThreshold')),minSource:Number(get('minSource')) });
      break;
    case 'request':
      await dataSource.request(org,{ type:get('type'),subject:get('subject'),details:get('details'),serviceId:get('serviceId')||undefined });
      break;
    case 'ticket':
      await dataSource.updateRequest(form.dataset.org||org,form.dataset.id,{ status:get('status')||undefined,reply:get('reply')||undefined });
      break;
    case 'onboard': {
      const id=await dataSource.onboard({ name:get('name'),domain:get('domain'),kind:get('kind') });
      await switchOrg(id,false,'admin');
      flash('Workspace created.'); return true;
    }
    case 'invite': {
      const result=await dataSource.invite(org,{ email:get('email'),role:get('role') });
      show('Invitation created','Share this link securely with the invited user.',
        '<div class="stack-form"><label>Invitation link<input readonly value="'+e(result.url)+'"></label></div>');
      return true;
    }
    case 'onboarding-ready':
      await dataSource.markReady(org);
      await loadPortal(org,currentRoute());
      if (form.dataset.return==='invitations') await membersDialog();
      flash('Workspace marked ready.');
      return true;
    case 'invitation-send': case 'invitation-resend': case 'invitation-revoke': {
      const sending=kind==='invitation-send';
      const revoking=kind==='invitation-revoke';
      const path=sending?'send':form.dataset.id+(revoking?'/revoke':'/resend');
      const result=await dataSource.invitationAction(org,path,sending?{name:get('name'),email:get('email'),role:get('role')}:undefined);
      await loadPortal(org,currentRoute());
      await membersDialog();
      flash(revoking?'Invitation revoked.':result.delivery==='sent'?'Invitation accepted by the email provider.':
        result.delivery==='failed'?'Invitation email could not be sent. Check its status before resending.':'Invitation changed during delivery.');
      return true;
    }
    case 'website-test':
      await dataSource.testWebsite(org,form.dataset.id);
      await loadPortal(org,currentRoute());
      flash('Signed delivery test passed.'); return true;
    case 'agency-property':
      await dataSource.agencyGoogle(org,'/'+form.dataset.id+'/property','PUT',{property:get('property')});
      break;
    case 'agency-unlink':
      await dataSource.agencyGoogle(org,'/'+form.dataset.id+'/property','DELETE');
      break;
    case 'agency-revoke':
      await dataSource.agencyGoogle(org,'','DELETE');
      break;
    case 'member-role':
      await dataSource.changeRole(org,form.dataset.id,get('role'));
      await membersDialog(); return true;
    case 'org-settings':
      await dataSource.settings(org,{name:get('name'),kind:get('kind'),timezone:get('timezone'),currency:get('currency')});
      break;
    case 'project': {
      const milestones=get('milestones').split('\n').map(line=>line.trim()).filter(Boolean)
        .map(line=>({name:line.replace(/^✓\s*/,'').trim(),complete:line.startsWith('✓')}));
      await dataSource.project(org,form.dataset.id,{name:get('name'),description:get('description'),status:get('status'),milestones});
      break;
    }
    case 'entitlement':
      await dataSource.entitlement(org,form.dataset.id,get('status'));
      break;
    case 'add-website':
      await dataSource.addWebsite(org,get('domain'));
      break;
    case 'google-property':
      await dataSource.google(org,form.dataset.id,'property','PUT',{property:get('property')});
      break;
    case 'google-sync':
      await dataSource.google(org,form.dataset.id,'sync','POST',ctx.range);
      await dataSource.google(org,form.dataset.id,'sync','POST',ctx.before);
      break;
    case 'google-disconnect':
      await dataSource.google(org,form.dataset.id,'','DELETE');
      break;
    case 'remove-member':
      await dataSource.removeMember(org,form.dataset.id);
      await membersDialog(); return true;
    default: return false;
  }
  if(kind.startsWith('crm-')) crmView.key='';
  await loadPortal(org,kind==='request'?'projects':currentRoute());
  flash('Saved.');
  return true;
}
window.addEventListener('hashchange',event=> {
  const editor = document.querySelector('[data-audit-editor-host]')?.shadowRoot?.querySelector('[data-audit-dirty="true"]');
  if (editor && !window.confirm('Leave the audit and discard unsaved edits?')) {
    history.replaceState(null,'',event.oldURL);
    return;
  }
  state.mobile=false;
  const hash=location.hash;
  const parameters=new URLSearchParams(hash.slice(1));
  if (!demoMode&&(hash.startsWith('#auth=')||hash.startsWith('#invite=')||hash==='#set-password'||parameters.has('access_token')||parameters.has('refresh_token')||parameters.has('error'))) {
    void boot();
  } else render(true);
});
document.addEventListener('visibilitychange',updatePolling);
theme();
if (demoMode) render();
else void boot();
