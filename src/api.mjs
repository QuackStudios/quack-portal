import { offset } from './domain.mjs';

let refresh;
export async function api(path, { method = 'GET', body, retry = true } = {}) {
  const options = { method, credentials: 'same-origin', cache: 'no-store' };
  if (body !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(body);
  }
  const response = await fetch('/api' + path, options);
  if (response.status === 401 && retry) {
    refresh ||= api('/auth/refresh', { method: 'POST', retry: false }).finally(() => { refresh = undefined; });
    await refresh;
    return api(path, { method, body, retry: false });
  }
  if (response.status === 204) return;
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(payload?.error?.message || 'Quack Portal is temporarily unavailable.');
    error.status = response.status;
    error.code = payload?.error?.code;
    throw error;
  }
  return payload;
}
const orgPath = id => '/orgs/' + encodeURIComponent(id);
const has = (item, id) => item.id === id;
const workspaceName = item => ({
  ...item,
  initials: item.name.split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase(),
  domain: '',
  outcome: '',
  empty: true,
  plan: 'No active services',
  paths: [],
  services: []
});
function calendarDate(timezone) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date());
  return ['year','month','day'].map(type => parts.find(part => part.type === type).value).join('-');
}

export function createPortalData() {
  /** @type {import('../contracts/api.js').Account | undefined} */
  let account;
  const snapshots = new Map();
  const loadAccount = async () => {
    account = await api('/me');
    account.organisations = account.organisations.map(workspaceName);
    return account;
  };
  const organisations = () => account?.organisations || [];
  const lookup = id => organisations().find(item => has(item, id));
  const snapshot = id => snapshots.get(id);
  async function loadLeads(id,start,end) {
    if (lookup(id)?.role==='viewer'&&!account.agency) return [];
    const leads=[];
    let cursor=0;
    while (cursor!==null) {
      const filters=new URLSearchParams({start,end,limit:'100',offset:String(cursor)});
      const response=await api(orgPath(id)+'/enquiries?'+filters);
      leads.push(...response.items);
      cursor=response.nextOffset;
      if (leads.length>=5000 && cursor!==null) throw new Error('Select a shorter reporting period to load these enquiries.');
    }
    return leads;
  }
  async function readReports(id,days,end) {
    const currentStart=offset(end,1-days);
    const report=(start,to)=>api(orgPath(id)+'/reports?'+new URLSearchParams({start,end:to,...(days===30?{rolling:'1'}:{})}));
    const [current,previous]=await Promise.all([report(currentStart,end),report(offset(end,1-days*2),offset(currentStart,-1))]);
    const ga4Reports=[...current.reports,...previous.reports].filter(item=>item.provider==='ga4'&&item.exact!==false).map(item=>item.payload);
    return {end,ga4Reports,enquiryReports:[current.enquiries,previous.enquiries],reports:current.reports,
      enquiryVersion:current.enquiryVersion,traffic:ga4Reports.flatMap(item=>item.points),
      reportVersion:JSON.stringify([current,previous].flatMap(result=>result.reports.map(row=>[row.provider,row.fetchedAt,row.status,row.errorCode])))};
  }
  return {
    loadAccount, organisations,
    get account() { return account; },
    clear() { account = undefined; snapshots.clear(); },
    async load(id, days) {
      const org = lookup(id);
      if (!org) throw new Error('Workspace unavailable.');
      const end = calendarDate(org.timezone);
      const start = offset(end, 1 - days * 2);
      const [data,leads,reporting]=await Promise.all([api(orgPath(id)+'/workspace'),loadLeads(id,start,end),readReports(id,days,end)]);
      const active = data.services.filter(item => item.status === 'Active');
      Object.assign(org, {
        domain: data.websites[0]?.domain || '',
        plan: active.length ? active.map(item => item.name).join(', ') : 'No active services',
        services: active.map(item => item.name)
      });
      const projects = data.projects.map(item => {
        const milestones = [...item.milestones].sort((a,b) => Number(b.complete)-Number(a.complete));
        const done = milestones.filter(step => step.complete).length;
        return { id:item.id, title:item.name,stage:item.status, steps:item.milestones, progress:milestones.length ? Math.round(done*100/milestones.length) : (item.status==='Complete'?100:0),
          milestones:milestones.map(step=>step.name),done,description:item.description };
      });
      snapshots.clear();
      snapshots.set(id, {...data,...reporting,leads,projects,timezone:org.timezone,hasForms:data.websites.length>0,
        activity:[],devices:[],channels:[],sources:[],landings:[],outcomes:[]});
    },
    async refreshReporting(id,days) {
      const old=snapshot(id);
      const org=lookup(id);
      if (!old||!org) return false;
      const end=calendarDate(org.timezone);
      const reporting=await readReports(id,days,end);
      const leadsChanged=end!==old.end||reporting.enquiryVersion!==old.enquiryVersion;
      if (!leadsChanged&&reporting.reportVersion===old.reportVersion) return false;
      const leads=leadsChanged&&account?await loadLeads(id,offset(end,1-days*2),end):old.leads;
      if (snapshot(id)!==old) return false;
      snapshots.set(id,{...old,...reporting,leads});
      return true;
    },
    async refreshConnections(id) {
      const old=snapshot(id);
      if (!old) return false;
      const {connections}=await api(orgPath(id)+'/workspace');
      if (snapshot(id)!==old||JSON.stringify(connections)===JSON.stringify(old.connections)) return false;
      snapshots.set(id,{...old,connections});
      return true;
    },
    syncFailures() { return api('/agency/google-sync-failures'); },
    get: snapshot,
    profile: org => snapshot(org.id).profile,
    requests: id => snapshot(id)?.requests || [],
    history: id => snapshot(id)?.history || [],
    getPreference: key => account?.[key],
    async setPreference(key, value) {
      if (key === 'theme') {
        await api('/me/preferences',{ method:'PUT',body:{ theme:value } });
        account.theme = value;
      }
    },
    saveLead(org, id, body) { return api(orgPath(org)+'/enquiries/'+id,{ method:'PATCH',body }); },
    saveProfile(org, body) { return api(orgPath(org)+'/profile',{ method:'PUT',body }); },
    request(org, body) { return api(orgPath(org)+'/requests',{ method:'POST',body }); },
    updateRequest(org, id, body) { return api(orgPath(org)+'/requests/'+id,{ method:'PATCH',body }); },
    interpret(org,id,range) { return api(orgPath(org)+'/insights/'+id+'/interpret',{method:'POST',body:range}); },
    feedback(org, body) { return api(orgPath(org)+'/insight-feedback',{ method:'PUT',body }); },
    invite(org, body) { return api(orgPath(org)+'/invitations',{ method:'POST',body }); },
    invitations(org) { return api(orgPath(org)+'/invitations'); },
    invitationAction(org,path,body) { return api(orgPath(org)+'/invitations/'+path,{method:'POST',body}); },
    markReady(org) { return api(orgPath(org)+'/onboarding/ready',{method:'POST'}); },
    async onboard(body) {
      const { id } = await api('/agency/organisations',{ method:'POST',body });
      await loadAccount();
      return id;
    },
    async settings(org,body) {
      await api(orgPath(org)+'/settings',{method:'PUT',body});
      await loadAccount();
    },
    project(org,id,body) { return api(orgPath(org)+'/projects/'+id,{method:'PUT',body}); },
    entitlement(org,id,status) { return api(orgPath(org)+'/entitlements/'+id,{method:'PUT',body:{status}}); },
    addWebsite(org,domain) { return api(orgPath(org)+'/websites',{method:'POST',body:{domain}}); },
    changeRole(org,id,role) { return api(orgPath(org)+'/members/'+id,{method:'PUT',body:{role}}); },
    members(org) { return api(orgPath(org)+'/members'); },
    removeMember(org,id) { return api(orgPath(org)+'/members/'+id,{ method:'DELETE' }); },
    google(org, provider, action, method='GET',body) {
      return api(orgPath(org)+'/google/'+provider+(action?'/'+action:''),{ method,body });
    },
    testWebsite(org,id) { return api(orgPath(org)+'/websites/'+id+'/test',{ method:'POST' }); },
    agencyGoogle(org,path='',method='GET',body) {
      return api(orgPath(org)+'/agency-google'+path,{method,body});
    }
  };
}
