import { CHANNELS, GRADES, METRICS, PROFILES, STATUSES, formatDate, inRange, effectiveGrade, isGenuine, change, sum, offset } from './domain.mjs';
import { icon, escape as e, num, percent, money, select, badge, gradeBadge, statusBadge, button, panelHeading, empty } from './ui.mjs';
import { spark } from './charts.mjs';

export const rangeLabel = range => formatDate(range.start) + ' – ' + formatDate(range.end, {day:'numeric',month:'short',year:'numeric'});
const textButton = (label, action, symbol = '') => '<button class="text-button" data-action="'+action+'">'+e(label)+(symbol?icon(symbol,14):'')+'</button>';
const panel = (title, subtitle, content, control = '', className = '', symbol = '') => '<section class="panel '+className+'">'+panelHeading(title,subtitle,control,symbol)+content+'</section>';
const line = (name, value, width, colour = '') => '<div class="bar-row"><div><span>'+e(name)+'</span><strong>'+e(value)+'</strong></div><div class="bar"><i style="width:'+width+'%'+(colour?';background:'+colour:'')+'"></i></div></div>';
const chartControl = metric => '<label class="select-shell chart-select">'+icon('analytics',16)+'<select data-control="metric" aria-label="Chart metric">'+select(Object.entries(METRICS).map(([key,item])=>[key,item.short]),metric)+'</select>'+icon('down',14)+'</label>';
export const metricSources = { sessions:'Google Analytics 4',enquiries:'Website submissions',qualified:'Portal qualification',rate:'GA4 and website submissions' };
export const metricDefinitions = { sessions:'Sessions recorded by the connected GA4 property.' };
const present = (key, value) => value == null ? '—' : key === 'rate' ? percent(value,2) : num(value);

function metricCards(ctx) {
  const { totals, previous, getSeries } = ctx;
  const symbols = { sessions:'bars', enquiries:'mail', qualified:'award', rate:'percent' };
  return '<div class="kpi-grid">'+Object.entries(METRICS).map(([key,metric])=>{
    const value=totals[key], delta=change(value,previous[key]);
    const points = value == null ? [] : getSeries(key).filter(point=>point.value!=null).map(point => point.value);
    return '<article class="kpi"><span class="tile-icon">'+icon(symbols[key],22)+'</span><div class="kpi-content"><div class="kpi-label">'+metric.label+'</div>'+
      '<div class="kpi-value">'+present(key,value)+'</div><div class="kpi-bottom"><span class="delta '+(delta == null ? 'neutral' : delta < 0 ? 'negative' : '')+'">'+
      (delta == null ? 'No comparison' : (delta>=0?'+':'')+percent(delta))+'</span><span class="kpi-caption">'+(delta == null ? '' : 'vs prior period')+'</span></div></div>'+
      spark(points)+'<button class="info-button" title="'+e(ctx.demoMode?metric.definition:metricDefinitions[key]||metric.definition)+'" aria-label="About '+e(metric.label)+'" data-action="metric:'+key+'">'+icon('info',15)+'</button></article>';
  }).join('')+'</div>';
}
function trend(ctx) {
  return panel('Website performance','Compared with the preceding '+ctx.days+' days',
    (ctx.getSeries(ctx.metric).some(point=>point.value != null) ?
      '<div class="chart-legend"><span><i></i>Current period</span><span><i></i>Previous period</span></div><div class="chart" id="trend" tabindex="0" aria-label="Trend chart. Use left and right arrow keys to inspect values."></div>' :
      empty('No traffic data yet','Connect an analytics property when live reporting is available.','analytics')),
    chartControl(ctx.metric),'performance','bars');
}
function journey(ctx) {
  const {totals,org,outcomes} = ctx;
  if (totals.sessions == null || (!ctx.demoMode && totals.rate==null)) return panel('Conversion journey','From visit to enquiry',empty('No journey data yet','Traffic and enquiry data will appear here once available.','funnel'),'','journey','funnel');
  const stages = [
    ['Website sessions',totals.sessions,100,'var(--accent)'],
    ['Website enquiries',totals.enquiries,100*totals.enquiries/totals.sessions,'var(--funnel-2)'],
    ['Qualified enquiries',totals.qualified,totals.enquiries ? 100*totals.qualified/totals.enquiries : 0,'var(--funnel-3)']
  ];
  const bookings = org.outcome === 'Bookings' ? outcomes.filter(item=>ctx.genuineIds.has(item.leadId)).length : 0;
  return panel('Conversion journey','Each bar shows the share of the previous step',
    '<div class="funnel">'+stages.map(([label,value,width,colour])=>line(label,num(value),value?width:0,colour)).join('')+'</div>'+
    '<div class="conversion-note"><span class="tile-icon">'+icon('percent',22)+'</span><div><strong>'+present('rate',totals.rate)+'</strong><span>Visit-to-enquiry rate</span></div></div>'+
    (org.outcome === 'Bookings' ? '<p class="panel-foot">'+num(bookings)+' sample bookings linked to enquiries in this period.</p>' : ''),'','journey','funnel');
}
function recent(ctx) {
  if (!ctx.canWrite) return panel('Website enquiries','Enquiry reporting',empty('Reporting access','Enquiry totals are available in the performance snapshot.'));
  const leads = ctx.leads.slice(0,4);
  return panel('Recent enquiries','Latest form submissions in this period',leads.length ? '<div class="recent-list">'+leads.map(lead=>
    '<button class="recent-item" data-action="lead:'+lead.id+'"><span class="person">'+e(lead.name.split(' ').map(word=>word[0]).join(''))+'</span><span class="recent-text"><strong>'+e(lead.name)+'</strong><small>'+e(lead.service)+'</small></span><span class="recent-grade">'+gradeBadge(effectiveGrade(lead,ctx.required))+'</span>'+statusBadge(lead.status)+'<time datetime="'+lead.date+'">'+formatDate(lead.date)+'</time></button>').join('')+'</div>' :
    empty('No enquiries in this period','Choose a different date range.'),textButton('View inbox','go:enquiries','arrow'),'recent-panel','mail');
}
function insightCard(item, full = false, ctx) {
  return '<article class="insight '+(full?'full-insight':'')+'"><div class="insight-icon '+item.tone+'">'+icon(item.icon,19)+'</div><div>'+badge(item.category,item.tone)+'<h3>'+e(item.title)+'</h3><p>'+e(item.evidence)+'</p>'+(full ? '<p>'+e(item.description)+'</p><small>'+(ctx?.demoMode?'Rule-based demo insight · Manual action':item.reviewed?'Reviewed':'Rule-based insight')+'</small>' : '')+
    textButton(item.action,'insight:'+item.id)+(full&&!ctx?.demoMode?(item.reviewed?'':textButton('Mark reviewed','insight-review:'+item.id))+textButton('Dismiss','insight-dismiss:'+item.id)+(ctx.canWrite&&ctx.data.interpretationEnabled?textButton('Suggest next step','insight-interpret:'+item.id):''):'')+'</div></article>';
}
function activity(ctx) {
  return panel('Agency activity','Updates from Quack Studios',ctx.data.activity.length ? '<ul class="activity">'+ctx.data.activity.map(item=>'<li><span class="tile-icon">'+icon('check',16)+'</span><div><strong>'+e(item.title)+'</strong><small>'+e(item.detail)+'</small></div><time datetime="'+item.date+'">'+formatDate(item.date)+'</time></li>').join('')+'</ul>' : empty('No activity yet','Website care updates will appear here.','clock'),textButton('View projects','go:projects','arrow'),'','activity');
}
function outcomesPanel(ctx, showLink = true) {
  return panel(ctx.org.outcome + ' & revenue','Illustrative '+(ctx.org.kind==='venue'?'booking and deposit':'order')+' records',
    '<div class="outcome-stats"><div><span>'+e(ctx.org.outcome)+'</span><strong>'+num(ctx.outcomes.length)+'</strong></div><div><span>'+(ctx.org.kind==='venue'?'Sample deposits':'Sample order value')+'</span><strong>'+money(sum(ctx.outcomes,'amount'))+'</strong></div></div>',showLink ? textButton('View outcomes','go:outcomes') : '');
}
export function overview(ctx) {
  const {org} = ctx;
  const hour=Number(new Intl.DateTimeFormat('en-AU',{timeZone:org.timezone||'Australia/Brisbane',hour:'numeric',hourCycle:'h23'}).format(new Date()));
  const greeting=hour<12?'Good morning.':hour<18?'Good afternoon.':'Good evening.';
  const websiteReady=Boolean(org.domain)&&(!ctx.demoMode||!org.empty);
  const websiteStatus=ctx.demoMode?(org.empty?'Setup required':'Demo data'):(websiteReady?'Website registered':'Setup required');
  return '<section class="hero"><div class="hero-copy"><div class="hero-overline">'+e(org.name)+'</div><h1 aria-label="'+e(org.name)+'">'+greeting+
    '</h1><p>Here’s how your website is performing, along with enquiries, projects and activity.</p><div class="hero-meta"><span class="website-chip">'+
    icon('globe',16)+' '+e(org.domain||'No website added')+'</span><span class="badge website-status '+(websiteReady?'muted':'amber')+'">'+
    icon(websiteReady?'check':'info',14)+e(websiteStatus)+'</span></div></div></section>'+
    metricCards(ctx)+'<div class="dashboard-grid overview-performance">'+trend(ctx)+journey(ctx)+'</div>'+
    '<div class="dashboard-grid overview-details">'+recent(ctx)+panel('Action Centre','Priorities based on your data',
      ctx.insights.length?ctx.insights.slice(0,2).map(item=>insightCard(item)).join(''):empty('Nothing needs attention','No rule met its threshold for this period.','spark'),
      textButton('View all','go:actions','arrow'),'action-panel','bolt')+'</div>'+
    '<div class="dashboard-grid overview-details">'+activity(ctx)+(org.outcome?outcomesPanel(ctx):'')+'</div>'+
    '<p class="overview-period">'+icon('clock',14)+' '+e(rangeLabel(ctx.range))+' · '+e(ctx.demoMode?'Brisbane time':org.timezone)+' · '+
    (ctx.demoMode?(org.empty?'Awaiting first data source':'Sample refreshed 21 Nov 2026'):(ctx.data.hasForms?'Website enquiries':'Awaiting first data source'))+'</p>';
}
const syncTime=(value,timezone)=>new Date(value).toLocaleString('en-AU',{timeZone:timezone,dateStyle:'medium',timeStyle:'short'});
const syncError=code=>({google_reauthorise:'Reconnect Google',google_access:'Google access denied',google_quota:'Google quota reached',
  google_unavailable:'Google temporarily unavailable',property_quarantined:'Assignment under review'}[code]||'Sync could not finish');
const dataDate=value=>value?formatDate(value,{day:'numeric',month:'short',year:'numeric'}):'No dated rows returned';
function integrationDetails(item,timezone) {
  if (!item) return '';
  return [item.lastSyncedAt?'Last successful sync '+syncTime(item.lastSyncedAt,timezone):'No successful sync yet',
    item.lastAttemptAt?'Last attempt '+syncTime(item.lastAttemptAt,timezone):'',
    item.nextSyncAt?(Date.parse(item.nextSyncAt)<=Date.now()?'Next sync queued':'Next sync '+syncTime(item.nextSyncAt,timezone)):'',
    item.lastSyncedAt?(item.finalised?'Finalised data · ':'Latest data · ') + dataDate(item.dataThrough):'',
    item.errorCode?syncError(item.errorCode):''].filter(Boolean).join(' · ');
}
export function realtimeReading(result,timezone) {
  const count=result?.activeUsers;
  const status={pending:'Checking Google Analytics…',unavailable:'Realtime is unavailable for this connection.',
    stale:result?.errorCode?syncError(result.errorCode):'Realtime is temporarily unavailable.'}[result?.status];
  return '<div class="workspace-summary"><div><strong>'+(count==null?'Active users':'Active users · '+num(count))+'</strong><small>'+
    e([status,result?.fetchedAt?'Updated '+syncTime(result.fetchedAt,timezone):''].filter(Boolean).join(' · ')||'Checking Google Analytics…')+'</small></div></div>';
}
function reportStats(metrics) {
  return '<dl class="report-stats">'+metrics.map(([label,value])=>
    '<div><dt>'+e(label)+'</dt><dd class="kpi-value">'+e(value)+'</dd></div>').join('')+'</dl>';
}
function searchBreakdown(rows,title,dimension) {
  if (!rows.length) return '';
  return '<table class="search-breakdown"><caption>'+e(title)+'</caption><thead><tr><th scope="col">'+e(dimension)+
    '</th><th scope="col">Clicks</th><th scope="col">Impressions</th></tr></thead><tbody>'+
    rows.map(row=>'<tr><th scope="row">'+e(row.keys?.[0])+'</th><td>'+num(row.clicks)+'</td><td>'+num(row.impressions)+'</td></tr>').join('')+'</tbody></table>';
}
function liveAnalytics(ctx) {
  const ga=ctx.data.reports.find(item=>item.provider==='ga4');
  const gsc=ctx.data.reports.find(item=>item.provider==='gsc');
  const value=ga?.payload, sessions=value?.totals.sessions;
  const asOf=item=>[
    item.propertyId?'Property '+item.propertyId:'',
    'Last successful sync '+syncTime(item.lastSyncedAt??item.fetchedAt,ctx.org.timezone),
    item.lastSyncedAt&&syncTime(item.fetchedAt,ctx.org.timezone)!==syncTime(item.lastSyncedAt,ctx.org.timezone)?'Snapshot '+syncTime(item.fetchedAt,ctx.org.timezone):'',
    (item.finalised?'Finalised data · ':'Latest data · ')+dataDate(item.dataThrough),
    item.exact===false?'Showing '+rangeLabel(item.payload.range):''
  ].filter(Boolean).join(' · ');
  const warning=item=>{
    const hours=item.provider==='ga4'?4:48;
    const text=item.status==='error'?'Showing saved data. '+syncError(item.errorCode)+'.':
      ctx.days===30&&Date.now()-Date.parse(item.fetchedAt)>hours*3600000?'This period’s snapshot is overdue for a refresh.':
      item.dataThrough&&item.dataThrough<offset(item.payload.range.end,item.provider==='ga4'?-4:-5)?'Google returned no newer dated rows for this period.':'';
    return text?'<p class="panel-foot">'+e(text)+'</p>':'';
  };
  const bars=rows=>'<div class="padded-bars">'+rows.map(item=>line(item.label||'Unspecified',num(item.sessions),sessions>0?Math.min(100,100*item.sessions/sessions):0)).join('')+'</div>';
  const organic=gsc?.payload.totals;
  const waiting=value?'Google returned no rows for this period.':ctx.days===30?'Reporting appears after the connected property syncs.':'Automatic reports cover the 30-day view.';
  const overview=value?reportStats([
    ['Active users',num(value.totals.activeUsers)],['Engaged sessions',num(value.totals.engagedSessions)],
    ['Engagement rate',percent(value.totals.engagementRate)],['Key events',num(value.totals.keyEvents)]
  ])+
    (value.sampledOrLimited?'<p class="panel-foot">Google flagged limited reporting for this period.</p>':'')+
    (value.timezone!==ctx.org.timezone?'<p class="panel-foot">GA4 and the workspace use different time zones. Enquiry conversion is unavailable.</p>':''):'';
  const breakdowns=organic?searchBreakdown(gsc.payload.queries,'Top queries','Query')+searchBreakdown(gsc.payload.pages,'Top pages','Page'):'';
  return page('Website Analytics','Traffic, acquisition and landing pages for '+rangeLabel(ctx.range)+'.',
    metricCards(ctx)+(ctx.data.connections?.some(item=>item.realtimeEnabled)?panel('Live Analytics','GA4 active users in the last 30 minutes',
      '<div id="realtime-reading" aria-live="polite">'+realtimeReading(ctx.realtime,ctx.org.timezone)+'</div>'):'')+
    (ga?panel('GA4 engagement',asOf(ga)+' · '+(value.timezone||'Property time'),overview+warning(ga),'','report-panel'):'')+
    '<div class="dashboard-grid">'+trend(ctx)+panel('Acquisition channels','Website sessions',value?.channels.length?bars(value.channels):empty('No acquisition data',waiting,'link'))+'</div>'+
    '<div class="dashboard-grid">'+panel('Landing pages','Top pages by website sessions',value?.pages.length?bars(value.pages):empty('No landing pages',waiting,'globe'))+
    panel('Devices','Website sessions',value?.devices.length?bars(value.devices):empty('No device data',waiting,'link'))+'</div>'+
    panel('Search Console',gsc?asOf(gsc)+' · Pacific time':'Organic search clicks, impressions and queries',
      organic?reportStats([
        ['Clicks',num(organic.clicks)],['Impressions',num(organic.impressions)],
        ['Click-through rate',percent(organic.ctr)],['Average position',num(organic.position)]
      ])+(breakdowns?'<div class="search-breakdowns">'+breakdowns+'</div>':'')+warning(gsc):
        empty('No Search Console data',gsc?'Google returned no finalised rows for this period.':'Reporting appears here after a connected property syncs.','search')+(gsc?warning(gsc):''),
      textButton('View integration','integration:gsc'),'report-panel'));
}
function page(title, description, content, control = '') {
  return '<header class="page-heading"><div><h1>'+e(title)+'</h1><p>'+e(description)+'</p></div>'+control+'</header>'+content;
}
export function analytics(ctx) {
  if (!ctx.demoMode) return liveAnalytics(ctx);
  const traffic = ctx.data.traffic.filter(item=>inRange(item,ctx.range));
  const total = ctx.totals.sessions;
  const splitRows = (names,key) => names.map((label,index)=>[label,traffic.reduce((value,item)=>value+item[key][index],0)]);
  const channels = splitRows(CHANNELS,'channels').sort((a,b)=>b[1]-a[1]);
  const paths = splitRows(ctx.org.paths,'paths').sort((a,b)=>b[1]-a[1]);
  const devices = splitRows(['Mobile','Desktop','Tablet'],'devices');
  const table = paths.map(([path,count])=>'<tr><th scope="row">'+e(path)+'</th><td>'+num(count)+'</td><td>'+percent(count/total)+'</td><td>'+num(ctx.genuineLeads.filter(lead=>lead.page===path).length)+'</td></tr>').join('');
  return page('Website Analytics','Traffic, acquisition and landing pages for '+rangeLabel(ctx.range)+'.',
    metricCards(ctx)+'<div class="dashboard-grid">'+trend(ctx)+panel('Acquisition channels','Share of website sessions',total ?
      '<div class="padded-bars">'+channels.map(([label,count])=>line(label,num(count)+' · '+percent(count/total,0),100*count/total)).join('')+'</div>' : empty('No acquisition data','A GA4 property is needed.','link'))+'</div>'+
    '<div class="dashboard-grid">'+panel('Landing pages','Sessions and form submissions by page',total ? '<div class="table-wrap"><table><thead><tr><th>Page</th><th>Sessions</th><th>Share</th><th>Enquiries</th></tr></thead><tbody>'+table+'</tbody></table></div>' : empty('No landing pages','Page activity will appear when a property is linked.','globe'))+
    panel('Devices','Share of website sessions',total?'<div class="padded-bars">'+devices.map(([label,count])=>line(label,percent(count/total,0),100*count/total)).join('')+'</div>':empty('No device data','A GA4 property is needed.','link'))+'</div>'+
    panel('Search Console','Organic search clicks, impressions and queries',empty('Search Console is disconnected','This workspace has no Search Console property. See Settings & Integrations for setup requirements.','search'),textButton('View integration','integration:gsc')));
}
export function filteredLeads(ctx) {
  const {filters}=ctx, search=filters.search.trim().toLowerCase();
  return ctx.leads.filter(lead => (!search || [lead.name,lead.email,lead.company,lead.service,lead.message].some(value=>String(value??'').toLowerCase().includes(search))) &&
    (!filters.grade || effectiveGrade(lead,ctx.required)===filters.grade) &&
    (!filters.status || lead.status===filters.status) && (!filters.service || lead.service===filters.service) && (!filters.source || lead.source===filters.source) &&
    (!filters.aged || (lead.date <= filters.aged && isGenuine(lead,ctx.required))))
    .sort((a,b)=>filters.sort==='name'?a.name.localeCompare(b.name):filters.sort==='oldest'?a.date.localeCompare(b.date):b.date.localeCompare(a.date));
}
export function leadRows(ctx) {
  const results = filteredLeads(ctx), max = Math.max(1,Math.ceil(results.length/12));
  const current = Math.min(ctx.pageNumber,max);
  const rows = results.slice((current-1)*12,current*12);
  return (rows.length?'<div class="table-wrap"><table class="lead-table"><thead><tr><th>Enquiry</th><th>Service</th><th>Source</th><th>Qualification</th><th>Status</th><th>Received</th></tr></thead><tbody>'+rows.map(lead=>'<tr><th scope="row"><button class="table-link" data-action="lead:'+lead.id+'"><strong>'+e(lead.name)+'</strong><small>'+e(lead.email)+'</small></button></th><td>'+e(lead.service)+'</td><td>'+e(lead.source)+'</td><td>'+gradeBadge(effectiveGrade(lead,ctx.required))+'</td><td>'+statusBadge(lead.status)+'</td><td>'+formatDate(lead.date)+'</td></tr>').join('')+'</tbody></table></div>':empty('No matching enquiries','Try another search, change the filters or select a different reporting period.'))+
    '<div class="table-footer"><span>'+num(results.length)+' '+(results.length===1?'enquiry':'enquiries')+'</span><div><button class="button small" data-action="page:'+Math.max(1,current-1)+'" '+(current<=1?'disabled':'')+'>Previous</button><span>Page '+current+' of '+max+'</span><button class="button small" data-action="page:'+Math.min(max,current+1)+'" '+(current>=max?'disabled':'')+'>Next</button></div></div>';
}
export function enquiries(ctx) {
  const filter=(name,label,options)=>'<label class="select-shell"><select data-control="filter:'+name+'" aria-label="'+label+'">'+select(options,ctx.filters[name])+'</select>'+icon('down',14)+'</label>';
  return page('Website Enquiries',ctx.demoMode?'Review and qualify website enquiries. Demo changes are saved in this browser.':'Review and qualify enquiries captured from your websites.',
    panel('Enquiry inbox',ctx.demoMode?'Website form sample':'Website submissions', '<div class="filter-bar"><label class="search">'+icon('search',17)+'<input type="search" placeholder="Search enquiries" aria-label="Search enquiries" value="'+e(ctx.filters.search)+'" data-control="search"></label>'+
    filter('grade','Qualification',[['','All qualifications'],...GRADES])+filter('status','Status',[['','All statuses'],...STATUSES])+filter('service','Service',[['','All services'],...(ctx.demoMode?ctx.org.services:[...new Set(ctx.leads.map(item=>item.service))].sort())])+filter('source','Source',[['','All sources'],...(ctx.demoMode?CHANNELS:[...new Set(ctx.leads.map(item=>item.source))].sort())])+filter('sort','Sort enquiries',[['latest','Newest first'],['oldest','Oldest first'],['name','Name A–Z']])+
    (ctx.filters.aged?textButton('Clear review queue','clear-queue'):'')+'</div><div id="results">'+leadRows(ctx)+'</div>')+manualWins(ctx,true),button('Export enquiries','export-leads','download'));
}
export function actions(ctx) {
  return page('Action Centre','Evidence-based priorities for '+rangeLabel(ctx.range)+'.',
    '<div class="source-strip">'+icon('spark',19)+'<div><strong>'+(ctx.demoMode?'Rules-based demo':'Rules-based observations')+'</strong><span>'+(ctx.demoMode?'Observations are calculated from your selected sample data and qualification settings.':'Observations use this workspace’s enquiry records and qualification settings.')+'</span></div>'+(ctx.canWrite?button('Ask about this period','assistant','help'):'')+'</div>'+
    (ctx.insights.length ? '<div class="two-col">'+ctx.insights.map(item=>insightCard({...item,reviewed:ctx.data.feedback?.some(row=>row.insight===item.id&&row.periodEnd===ctx.range.end&&row.state==='reviewed')},true,ctx)).join('')+'</div>' : '<section class="panel">'+empty('No signals in this period','There are no issues or opportunities that meet the configured thresholds. Try a wider date range.','spark')+'</section>'),
    button('Insight settings','go:settings','sliders'));
}
export const upgrades = [
  ['LeadFlow','Follow up on incoming enquiries and route them to the right person.','inbox'],
  ['Local SEO','Improve how your business appears in local search.','target'],
  ['Booking & payments','Connect appointment bookings and deposits to your website.','calendar'],
  ['CRM integration','Give your team a clear view of opportunities in its existing CRM.','layers'],
  ['AI reception','Handle common questions and direct more complex enquiries to your team.','spark'],
  ['Automated follow-up','Create reminders and follow-up workflows for outstanding quotes.','bolt']
];
export function services(ctx) {
  if (!ctx.demoMode) {
    const active=ctx.data.services.filter(item=>item.status);
    const available=ctx.data.services.filter(item=>item.status!=='Active');
    const cards=available.map(item=>'<article class="panel offering"><span class="tile-icon">'+icon('layers',20)+'</span><h3>'+e(item.name)+'</h3><p>'+e(item.description)+'</p>'+
      (ctx.canWrite?button('Enquire about '+item.name,'upgrade:'+item.id):'')+(ctx.canOnboard?button('Manage','entitlement:'+item.id):'')+'</article>').join('');
    return page('My Services','View the services enabled for your organisation.',
      panel('Current services','Managed by Quack Studios',active.length?
        '<ul class="notes">'+active.map(item=>'<li>'+e(item.name)+' '+badge(item.status,item.status==='Active'?'green':'muted')+(ctx.canOnboard?' '+button('Manage','entitlement:'+item.id):'')+'</li>').join('')+'</ul>':
        empty('No active services','Available services are listed below.','layers'))+
      panel('My website','Registered website',e(ctx.org.domain||'Website not registered'))+
      (cards?'<div class="section-label"><div><h2>Explore upgrades</h2></div></div><div class="card-grid">'+cards+'</div>':''));
  }
  return page('My Services','See your Quack Studios plan and explore available services.',
    panel('Current plan',ctx.org.empty?'No services configured':'Demonstration subscription','<div class="plan"><span class="tile-icon">'+icon('layers',22)+'</span><div><h3>'+e(ctx.org.plan)+'</h3><p>'+ (ctx.org.empty?'Ask Quack Studios about a service for this workspace.':'Website reviews, performance reporting and website support.')+'</p></div>'+badge(ctx.org.empty?'Unconfigured':'Sample plan',ctx.org.empty?'muted':'green')+'</div>',textButton('Request support','request'))+
    panel('My website','Domain and website care','<div class="workspace-summary"><div><strong>'+e(ctx.org.domain||'Website not registered')+'</strong><small>Live uptime and maintenance monitoring are unavailable in this demo.</small></div>'+button('View website activity','go:projects','clock')+'</div>')+
    '<div class="section-label"><div><h2>Explore upgrades</h2><p>Optional services offered by Quack Studios.</p></div></div><div class="card-grid">'+upgrades.map(([title,description,symbol],index)=>'<article class="panel offering"><span class="tile-icon">'+icon(symbol,20)+'</span><h3>'+title+'</h3><p>'+description+'</p>'+button('Enquire about '+title,'upgrade:'+index)+'</article>').join('')+'</div>');
}
export function projects(ctx) {
  const projects = ctx.data.projects.map(project=>'<div class="project"><div><h3>'+e(project.title)+'</h3>'+statusBadge(project.stage)+'</div><progress value="'+project.progress+'" max="100" aria-label="'+e(project.title)+' progress"></progress><ul>'+project.milestones.map((milestone,index)=>'<li>'+icon(index<project.done?'check':'clock',15)+' '+e(milestone)+'</li>').join('')+'</ul>'+(!ctx.demoMode&&ctx.canOnboard?button('Edit project','project:'+project.id):'')+'</div>').join('');
  const requests = ctx.requests.map(item=>'<button class="request-row" data-action="ticket:'+item.id+'"><span class="tile-icon">'+icon('brief',16)+'</span><span><strong>'+e(item.subject)+'</strong><small>'+e(item.type)+(item.attachment?' · Attachment recorded':'')+'</small></span>'+statusBadge(item.status)+'</button>').join('');
  return page('Projects & Requests','See work in progress and track requests with Quack Studios.',
    '<div class="two-col">'+panel('Projects','Milestones and progress',projects || empty('No projects yet','Active Quack Studios projects will appear here.','brief'),!ctx.demoMode&&ctx.canOnboard?button('Add project','project','plus'):'')+
    panel('Support requests',ctx.demoMode?'Demo submissions are saved in this browser.':'Requests and replies for this workspace.',requests||empty('No requests yet','Create a request for a website update, help or an upgrade.'))+'</div>'+activity(ctx),
    ctx.canWrite?button('New request','request','plus',true):'');
}
export const integrations = [
  ['ga4','Google Analytics 4','Website traffic and acquisition','GA','demo','Read-only Google Analytics Data API. Authorise reporting access and choose a property on the production backend.'],
  ['gsc','Search Console','Organic search visibility','SC','none','Requires read-only Search Console access and a verified property. Search Console clicks are measured separately from GA4 sessions.'],
  ['forms','Website forms','Enquiry intake and attribution','WF','demo','A server-to-server form integration will need a scoped signing secret, stable submission IDs and replay protection. Existing email and CRM delivery can stay in place.'],
  ['ghl','CRM connection','Contacts and opportunities from a connected CRM','CRM','none','Connect a CRM to make its records available in the workspace.'],
  ['outcomes','Bookings & payments','Bookings, orders and payment records','BP','conditional','A booking, commerce or payment provider is needed to sync outcome records.'],
];
export function settings(ctx) {
  const cards=integrations.map(([id,title,description,mark,mode])=>{
    const hasDemo=ctx.demoMode&&!ctx.org.empty&&(mode==='demo'||(mode==='conditional'&&ctx.org.outcome));
    const configured=!ctx.demoMode && id==='forms' && ctx.data.hasForms;
    if (id==='ghl') {
      const status=ctx.data.crm?.status;
      return '<article class="panel integration"><div class="integration-top"><span class="integration-mark">CRM</span>'+
        badge(crmStatus(status),status==='connected'?'green':'muted')+'</div><h3>'+title+'</h3><p>'+description+'</p>'+
        button(ctx.canOnboard&&!ctx.demoMode?'Manage CRM connection':'Open CRM','integration:ghl')+'</article>';
    }
    const item=ctx.data.connections?.find(item=>item.provider===id);
    const status=item?.status;
    return '<article class="panel integration"><div class="integration-top"><span class="integration-mark">'+mark+'</span>'+badge(hasDemo?'Demo dataset':configured?'Registered':status==='connected'?'Connected':status==='select_property'?'Select property':status==='error'?'Sync error':'Disconnected',hasDemo||configured||status==='connected'?'green':'muted')+'</div><h3>'+title+'</h3><p>'+description+'</p><small>'+ e(hasDemo?'Sample data through 21 Nov 2026':configured?'Ready for signed website deliveries':integrationDetails(item,ctx.org.timezone)||'No live connection')+'</small>'+button('Setup details','integration:'+id)+'</article>';
  }).join('');
  const profile=ctx.profile;
  return page('Settings & Integrations',ctx.demoMode?'Manage reporting sources and tune the demonstration qualification rules.':'Manage reporting sources and workspace qualification rules.',
    '<div class="card-grid">'+cards+'</div>'+panel('Qualification & insights',ctx.demoMode?'Settings apply to this demo workspace and recalculate the inbox and Action Centre.':'Rules apply to enquiries and the Action Centre.',
      ctx.canAdmin?'<form class="settings-form" data-form="profile"><label>Required detail<input name="required" value="'+e(profile.required)+'" required maxlength="'+(ctx.demoMode?50:45)+'"></label><label>Unreviewed lead threshold<input name="reviewThreshold" type="number" min="1" max="'+(ctx.demoMode?100:50)+'" value="'+profile.reviewThreshold+'" required></label><label>Minimum enquiries per source<input name="minSource" type="number" min="3" max="100" value="'+profile.minSource+'" required></label><button class="button primary">Save rules</button></form>':'<p class="panel-foot">A workspace administrator can update these rules.</p>')+
    panel('Workspace',ctx.demoMode?'Demo data is stored per organisation in this browser.':e(ctx.org.timezone)+' · '+e(ctx.org.currency),
      '<div class="workspace-summary"><div><strong>'+e(ctx.org.name)+'</strong><small>'+e(PROFILES[ctx.org.kind].label)+' · '+e(ctx.org.domain||'No website registered')+'</small></div>'+(ctx.demoMode?button('Add demo workspace','onboard','plus'):ctx.canAdmin?button('Manage members','members','plus')+button('Edit settings','org-settings','settings'):'')+'</div>'));
}
const crmStatus=status=>({disconnected:'Disconnected',pending:'Awaiting first sync',connected:'Connected',error:'Sync error',syncing:'Syncing',
  unavailable:'Unavailable'})[status]||'Disconnected';
export const crmIssue=code=>({
  crm_access_denied:'Review the CRM token, location and required permissions.',
  crm_rate_limited:'The CRM provider has rate limited requests.',
  crm_secret_unavailable:'Reconnect this CRM to refresh its credential.',
  crm_snapshot_limit:'The CRM exceeds the supported snapshot size.',
  crm_incomplete:'The provider returned an incomplete snapshot.',
  crm_response_invalid:'The CRM returned an unexpected response.'
})[code]||'The CRM could not complete its last sync.';
const crmTime=(value,timezone)=>new Intl.DateTimeFormat('en-AU',{timeZone:timezone,dateStyle:'medium',timeStyle:'short'}).format(new Date(value));
export function crm(ctx) {
  const {tab,filters,loading,result,error}=ctx.crmView;
  const tabs='<div class="form-actions crm-tabs" role="group" aria-label="CRM views">'+
    [['overview','Overview'],['contacts','Contacts'],['pipeline','Sales pipeline']].map(([id,label])=>
      '<button class="button'+(tab===id?' primary':'')+'" type="button" aria-pressed="'+(tab===id)+'" data-action="crm-tab:'+id+'">'+label+'</button>').join('')+'</div>';
  const moneyValue=value=>value==null?'Unavailable':new Intl.NumberFormat('en-AU',{style:'currency',currency:result.currency,maximumFractionDigits:2}).format(value);
  const detailLink=(id,label)=>'<button class="text-button" data-action="crm-contact:'+e(id)+'">'+e(label)+'</button>';
  const paging=hasMore=>'<div class="table-footer"><span>Page '+filters.page+'</span><div>'+
    (filters.page>1?button('Previous','crm-page:previous'):'')+(hasMore?button('Next','crm-page:next'):'')+'</div></div>';
  const status=result?.status;
  const statusText=result?.lastSyncedAt?'Last synced '+crmTime(result.lastSyncedAt,ctx.org.timezone):'No successful sync yet';
  let content;
  if(ctx.demoMode) content=panel('CRM connection','',empty('Live CRM required','CRM records appear in a connected client workspace.','layers'));
  else if(loading) content=panel('CRM records','', '<p class="crm-note" role="status">Loading CRM records…</p>');
  else if(error) content=panel('CRM records','', '<p class="crm-note" role="alert">'+e(error)+'</p>',button('Retry','crm-retry'));
  else if(!result?.data) content=panel('CRM connection',status&&!['disconnected','unavailable'].includes(status)?statusText:'',
    empty(crmStatus(status),status==='error'?crmIssue(result.errorCode):status==='pending'?'Run the first sync to load CRM records.':
      status==='unavailable'?'CRM access is unavailable for your account.':status==='syncing'?'Refresh to check for the completed snapshot.':
      'Ask Quack Studios to connect this workspace to its CRM.','layers'),status==='syncing'?button('Refresh','crm-retry'):'');
  else if(tab==='contacts') {
    const {records,total,sources}=result.data;
    const form='<form class="filter-bar" data-form="crm-filters"><label class="search">'+icon('search',17)+
      '<input name="q" type="search" placeholder="Search contacts" aria-label="Search contacts" maxlength="100" value="'+e(filters.q)+'"></label>'+
      '<label class="select-shell"><select name="filter" aria-label="Contact source">'+select([['','All sources'],...sources],filters.filter)+'</select></label>'+
      '<button class="button">Apply filters</button></form>';
    const rows=records.map(row=>'<tr><th scope="row">'+detailLink(row.id,row.name)+'</th><td>'+e(row.company||'—')+
      '</td><td>'+e(row.email||'—')+'</td><td>'+e(row.source||'Unattributed')+'</td></tr>').join('');
    content=panel('Contacts',num(total)+' matching contacts',form+(rows?'<div class="table-wrap"><table><thead><tr><th>Name</th><th>Company</th>'+
      '<th>Email</th><th>Source</th></tr></thead><tbody>'+rows+'</tbody></table></div>':empty('No matching contacts','Change the search or source filter.','user'))+
      paging(filters.page*25<total));
  } else if(tab==='pipeline') {
    const {pipeline,pipelines,owners,stages}=result.data;
    const form='<form class="filter-bar crm-pipeline-filters" data-form="crm-filters"><label>Pipeline<span class="select-shell"><select name="pipeline">'+
      select(pipelines.map(row=>[row.id,row.name]),pipeline)+'</select></span></label><label>Owner ID<span class="select-shell"><select name="owner">'+
      select([['','All owners'],...owners],filters.owner)+'</select></span></label><label>Created from<input type="date" name="from" value="'+e(filters.from)+
      '"></label><label>Created to<input type="date" name="to" value="'+e(filters.to)+'"></label><button class="button">Apply filters</button></form>';
    const columns=stages.map(stage=>'<section class="crm-stage"><h3>'+e(stage.name)+' '+badge(num(stage.total))+'</h3>'+
      (stage.records.length?'<ul>'+stage.records.map(row=>'<li><strong>'+e(row.name)+'</strong><span>'+moneyValue(row.value)+'</span>'+
        '<small>'+e(row.contact||'No contact linked')+' · '+e(row.status)+'</small></li>').join('')+'</ul>':
        '<p class="crm-note">No opportunities on this page.</p>')+'</section>').join('');
    content=panel('Sales pipeline','Filter opportunities by creation date, owner or pipeline.',form+
      (columns?'<div class="crm-board" tabindex="0" aria-label="Pipeline stages">'+columns+'</div>':
        empty('No pipelines available','Set up a pipeline in the connected CRM.','layers'))+paging(stages.some(stage=>stage.total>filters.page*25)));
  } else {
    const m=result.data.metrics;
    const maxLeads=Math.max(1,...m.window.map(row=>row.count));
    const summary=[['New contacts',num(m.contacts)],['Opportunities built',num(m.opportunities)],['Open pipeline value',moneyValue(m.openValue)],
      ['Won / lost',num(m.won)+' / '+num(m.lost)],['Win rate',m.winRate==null?'Unavailable':percent(m.winRate)],['Won opportunity value',moneyValue(m.wonValue)]];
    const metrics='<dl class="crm-metrics">'+summary.map(([label,value])=>'<div class="panel"><dt>'+label+'</dt><dd>'+value+'</dd></div>').join('')+'</dl>';
    const trend='<div class="crm-chart" aria-label="Daily new contacts" role="group">'+m.window.map(row=>
      '<div title="'+e(formatDate(row.date)+' · '+num(row.count)+' new contacts')+'" aria-label="'+e(formatDate(row.date)+' · '+num(row.count))+
      '"><i style="height:'+100*row.count/maxLeads+'%"></i></div>').join('')+'</div>';
    const sources=m.sources.length?'<div class="padded-bars">'+m.sources.map(([label,count])=>line(label,num(count),100*count/m.sources[0][1])).join('')+'</div>':
      empty('No new contacts','Acquisition sources appear when contacts enter the CRM.','target');
    const activity=m.activity.length?'<ul class="activity">'+m.activity.map(row=>'<li><span class="tile-icon">'+icon(row.kind==='contact'?'user':'layers',16)+
      '</span><div><strong>'+e(row.label)+'</strong><small>'+e(row.kind==='contact'?'Contact updated':'Opportunity updated')+'</small></div><time datetime="'+
      e(row.at)+'">'+e(crmTime(row.at,ctx.org.timezone))+'</time></li>').join('')+'</ul>':empty('No recent CRM activity','Recent record updates will appear here.','activity');
    content=metrics+'<div class="dashboard-grid">'+panel('Contact acquisition','Daily new contacts · '+ctx.days+' days',trend)+
      panel('Acquisition sources','New contacts by CRM source',sources)+'</div>'+
      panel('Recent CRM activity','Latest updates in the last successful snapshot',activity)+
      '<p class="crm-note">Opportunity totals reflect records created in the selected period. Won value is recorded deal value. Collected revenue and follow-up tasks are unavailable.</p>';
  }
  return page('CRM','Contacts, sales activity and opportunities for '+ctx.org.name+'.',
    tabs+(result?.data?'<p class="crm-note" role="status">'+e(statusText)+(status==='error'?' · '+e(crmIssue(result.errorCode)):'')+'</p>':'')+
    content,ctx.canOnboard&&!ctx.demoMode?button('Manage connection','crm-manage','settings'):'');
}
export function auditList(ctx,agency) {
  const {loading,error,result,filters,page:pageNumber}=ctx.auditView;
  const title=agency?'Agency Audit Desk':'Approved Reports';
  const states={requested:'Requested',generating:'Generating',draft:'Ready for review',failed:'Failed',approved:'Approved',
    sent:'Sent',archived:'Archived'};
  const results=result?.audits??[];
  const rows=results.map(row=>{
    const id=encodeURIComponent(row.id);
    const href=agency?'#audit-desk/'+encodeURIComponent(row.org_id)+'/'+id:
      '/orgs/'+encodeURIComponent(ctx.org.id)+'/audits/'+(row.linked?'linked/':'')+id;
    const status=(!agency||row.status==='approved'&&row.org_id!==result.prospectOrgId)?'Approved':
      row.status==='approved'?'Approved · awaiting send':row.status==='pending_evidence'?'Pending evidence':states[row.status];
    return '<tr><th scope="row">'+e(row.name)+(agency&&row.email?'<small>'+e(row.email)+'</small>':'')+(agency&&row.proRequests?'<small>'+e(row.proRequests)+' Pro '+(row.proRequests===1?'enquiry':'enquiries')+'</small>':'')+'</th>'+
      (agency?'<td>'+e(row.website_url||'—')+'</td>':'')+'<td>'+badge(status||'Unavailable',row.status==='failed'?'red':row.status==='sent'?'green':'muted')+
      '</td><td>'+e(new Date(row.updated_at).toLocaleDateString('en-AU',{timeZone:ctx.org.timezone}))+
      '</td><td><a class="text-button" href="'+e(href)+'">'+(agency?'Open review':'Open report')+icon('arrow',14)+'</a></td></tr>';
  }).join('');
  const search=agency?'<form class="filter-bar" data-form="audit-filters"><label class="search">'+icon('search',16)+
    '<input type="search" name="q" aria-label="Search audits" placeholder="Search audits" maxlength="120" value="'+e(filters.q)+'"></label>'+
    '<label class="select-shell"><select name="status" aria-label="Audit status">'+select([['','All active statuses'],...Object.entries({...states,requested:'Unclaimed requests'})],filters.status??'')+
    '</select></label><label class="select-shell"><select name="sort" aria-label="Sort audits">'+select([['newest','Newest first'],['oldest','Oldest first']],filters.sort??'newest')+
    '</select></label><button class="button">Apply filters</button></form>':'';
  const table='<div class="table-wrap"><table><thead><tr><th>Report or request</th>'+(agency?'<th>Website</th>':'')+
    '<th>Status</th><th>Updated</th><th>Open</th></tr></thead><tbody>'+rows+'</tbody></table></div>';
  const pagination=agency&&(pageNumber>1||result?.hasMore)?'<div class="table-footer"><span>Page '+pageNumber+'</span><div>'+
    (pageNumber>1?button('Previous','audit-page:previous'):'')+(result?.hasMore?button('Next','audit-page:next'):'')+'</div></div>':'';
  return page(title,agency?'Review audit requests, reports and customer delivery.':'Approved audit reports for '+ctx.org.name+'.',
    panel(agency?'Audit queue':'Workspace reports','',search+(loading?'<p class="crm-note" role="status">Loading audits…</p>':
      error?'<p class="crm-note" role="alert">'+e(error)+'</p>':rows?table+pagination:empty('No matching audits',
        agency?'Adjust the search or status filter.':'Approved reports will appear here when available.','overview')),button('Refresh','audit-refresh')),
    agency?'<a class="button" href="/agency/audits/pro">Pro audit enquiries</a>':'');
}
export const googleSetup = {
  ga4:'Ask the property administrator to grant your Google account Viewer access. Use the property already receiving this website’s traffic. For a new site, create a GA4 property and install its tag once.',
  gsc:'Ask a verified owner to grant your Google account access. If the site has no property, add it first and verify ownership. Domain properties use DNS verification.'
};
function agencyOnboarding(ctx) {
  const {org,data}=ctx;
  const googleRows=[['ga4','Google Analytics 4'],['gsc','Search Console']].map(([id,label])=>{
    const connection=data.connections.find(item=>item.provider===id);
    const status=connection?.status==='error'?'Sync error':connection?.status==='connected'?'Linked':connection?'Choose property':'Unlinked';
    const source=connection?.agencyManaged?'Agency Google account':'Workspace Google account';
    return '<div class="workspace-summary"><div><strong>'+label+' · '+status+'</strong><small>'+
      e(connection?[source,connection.propertyId,integrationDetails(connection,org.timezone)].filter(Boolean).join(' · '):googleSetup[id])+'</small></div>'+
      button('Manage '+label,'agency-google:'+id)+'</div>';
  });
  const tested=data.websites.some(site=>site.lastTestAt);
  const onboarding=data.onboarding;
  const access=onboarding?.state==='Draft'
    ? (onboarding.hasWebsite?'Review the setup above, then mark the workspace ready. Google connections and the form test are optional.':'Register an enabled website before marking the workspace ready.')
    : onboarding?.state==='Invited'?'An invitation was sent. Access starts when the client accepts.'
    : onboarding?.state==='Active'?'Manage members and additional invitations.'
    :'Review client access and send the invitation when you are ready.';
  return panel('Client onboarding',org.name,
    googleRows.join('')+
    '<div class="workspace-summary"><div><strong>Website enquiries</strong><small>'+e(tested?'Signed delivery test passed':data.websites.length?'Website registered · Test delivery next':'Register the client website')+
    '</small></div>'+button('Configure website forms','integration:forms')+'</div>'+
    '<div class="workspace-summary"><div><strong>Lead qualification</strong><small>Required detail · '+e(ctx.profile.required)+'</small></div>'+
    button('Review qualification rules','go:settings')+'</div>'+
    '<div class="workspace-summary"><div><strong>Services</strong><small>'+e(data.services.filter(service=>service.status==='Active').map(service=>service.name).join(', ')||'No services enabled')+'</small></div>'+
    button('Review services','go:services')+'</div>'+
    '<div class="workspace-summary"><div><strong>Client access</strong> '+badge(onboarding?.state||'Draft',onboarding?.state==='Active'?'green':'muted')+
    '<small>'+e(access)+'</small></div>'+
    (onboarding?.state==='Draft'?(onboarding.hasWebsite?button('Mark ready','onboarding-ready','check'):''):button('Manage invitations','members'))+
    '</div>',button('Agency Google account','agency-account','settings'),'onboarding-panel');
}
export function admin(ctx) {
  const rows=ctx.organisations.map(org=>'<tr><th scope="row"><span class="table-org"><span class="org-avatar">'+e(org.initials)+'</span><span><strong>'+e(org.name)+'</strong><small>'+e(org.domain||'Website pending')+'</small></span></span></th><td>'+e(PROFILES[org.kind].label)+'</td><td>'+badge(ctx.demoMode?(org.empty?'Setup required':'Sample data'):'Registered',ctx.demoMode&&org.empty?'amber':'green')+'</td><td>'+e(org.plan)+'</td><td>'+textButton(ctx.demoMode?'Preview workspace':'Open workspace','preview:'+org.id)+'</td></tr>').join('');
  const allRequests=ctx.organisations.flatMap(org=>ctx.getRequests(org.id).map(item=>({org,item})));
  const queue=allRequests.map(({org,item})=>'<button class="request-row" data-action="admin-ticket:'+e(org.id)+':'+item.id+'"><span class="tile-icon">'+icon('brief',16)+'</span><span><strong>'+e(item.subject)+'</strong><small>'+e(org.name)+' · '+e(item.type)+'</small></span>'+statusBadge(item.status)+'</button>').join('');
  const history=ctx.history.slice(0,8).map(event=>'<li><span class="tile-icon">'+icon('clock',15)+'</span><div><strong>'+e(event.action)+'</strong><small>'+e(event.target)+'</small></div><time datetime="'+e(event.at)+'">'+new Date(event.at).toLocaleDateString('en-AU',{timeZone:'Australia/Brisbane'})+'</time></li>').join('');
  return page('Agency Admin','Quack Studios workspace directory and request queue.',
    '<div class="source-strip">'+icon('shield',19)+'<div><strong>'+(ctx.demoMode?'Demo admin view':'Agency workspace')+'</strong><span>'+(ctx.demoMode?'Workspace previews, request updates and activity logs are local to this browser.':'Open a workspace to view its requests and activity.')+'</span></div></div>'+
    (!ctx.demoMode&&ctx.canOnboard?agencyOnboarding(ctx)+panel('Google sync issues','Across client workspaces',
      '<div id="google-sync-issues" aria-live="polite">'+googleSyncIssues(ctx.syncIssues,ctx.org.timezone)+'</div>'):'')+
    panel('Client organisations','Workspaces and integration readiness','<div class="table-wrap"><table><thead><tr><th>Organisation</th><th>Business type</th><th>Data status</th><th>Plan</th><th>Workspace</th></tr></thead><tbody>'+rows+'</tbody></table></div>')+
    '<div class="two-col">'+panel('Agency request queue','Support and service enquiries',queue||empty('No open requests',ctx.demoMode?'Requests submitted in demo workspaces appear here.':'Requests for the selected workspace appear here.'))+
    panel('Workspace activity',ctx.org.name,history?'<ul class="activity">'+history+'</ul>':empty('No changes recorded','Preview and request activity will be logged here.','clock'))+'</div>',ctx.canOnboard?button('Add workspace','onboard','plus',true):'');
}
export function googleSyncIssues(items,timezone) {
  if (!items?.length) return '<p class="panel-foot">'+(items?'No current sync errors.':'Checking connection status…')+'</p>';
  return items.map(item=>'<div class="workspace-summary"><div><strong>'+e(item.organisation+' · '+(item.provider==='ga4'?'GA4':'Search Console'))+
    '</strong><small>'+e(integrationDetails(item,timezone))+'</small></div>'+button('Open workspace','preview:'+item.orgId)+'</div>').join('');
}
export function outcomes(ctx) {
  const rows=ctx.outcomes.slice(0,30).map(item=>'<tr><th scope="row">'+e(item.id)+'</th><td>'+e(item.label)+'</td><td>'+formatDate(item.date)+'</td><td>'+money(item.amount)+'</td></tr>').join('');
  
  return page((ctx.org.outcome||'Bookings')+' & Revenue','Sample commercial outcomes for '+rangeLabel(ctx.range)+'.',
    outcomesPanel(ctx,false)+panel('Sample records',ctx.outcomes.length>30?'Latest 30 records in this period':'Records in this period',rows?'<div class="table-wrap"><table><thead><tr><th>Reference</th><th>Description</th><th>Date</th><th>Sample value</th></tr></thead><tbody>'+rows+'</tbody></table></div>':empty('No outcomes in this period','Try a different date range.','card'))+
    manualWins(ctx));
}

function manualWins(ctx, hideEmpty = false) {
  const rows = ctx.genuineLeads.filter(lead=>lead.status==='Won').map(lead=>'<tr><th scope="row"><button class="table-link" data-action="lead:'+lead.id+'">'+e(lead.name)+'</button></th><td>'+e(lead.service)+'</td><td>'+(lead.saleValue==null?'—':(ctx.demoMode?money(lead.saleValue):new Intl.NumberFormat('en-AU',{style:'currency',currency:lead.saleCurrency||ctx.org.currency}).format(lead.saleValue)))+'</td></tr>').join('');
  if (hideEmpty && !rows) return '';
  return panel('Manually recorded wins',ctx.demoMode?'Demo entries for enquiries received in this reporting period.':'Confirmed values entered by workspace members for enquiries in this period.',rows?'<div class="table-wrap"><table><thead><tr><th>Enquiry</th><th>Service</th><th>Recorded sale value</th></tr></thead><tbody>'+rows+'</tbody></table></div>':empty('No manual wins','Mark an enquiry as Won to record an outcome.','target'));
}
