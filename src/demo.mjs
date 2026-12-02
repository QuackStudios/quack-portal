import { CHANNELS, TODAY, offset, PROFILES } from './domain.mjs';

const organisations = [
  { id:'northline', name:'Northline Plumbing', initials:'NP', kind:'trade', domain:'northline.example', plan:'Website Care', scale:1, services:['Emergency plumbing','Blocked drains','Hot water','Leak detection'], paths:['/','/blocked-drains','/emergency-plumbing','/hot-water','/contact'] },
  { id:'willow', name:'Willow & Stone', initials:'WS', kind:'venue', domain:'willowandstone.example', plan:'Venue Growth', scale:.73, services:['Wedding reception','Private events','Venue inspection','Corporate events'], paths:['/','/weddings','/private-events','/gallery','/enquire'], outcome:'Bookings' },
  { id:'form', name:'Form & Field', initials:'FF', kind:'shop', domain:'formandfield.example', plan:'Commerce Care', scale:1.76, services:['Trade orders','Product enquiry','Delivery','Custom order'], paths:['/','/collections/lighting','/collections/living','/products/forma','/contact'], outcome:'Orders' },
];
const first = ['Olivia','James','Sophie','Daniel','Amelia','Liam','Chloe','Ethan','Isla','Noah','Zoe','Grace','Archie','Mia','Henry','Eva','Matilda','Jack','Charlotte','Sam','Ava','Leo','Lucy','Finn'];
const last = ['Mitchell','Anderson','Chen','Wilson','Taylor','Nguyen','Harris','Clarke','Martin','Patel','Davis','Brooks','Kelly','Morgan','Bennett','Tan','Reed','Wong','Hill','Young','Turner'];
const weekdayWave = [.94,1.13,1.02,1.25,1.04,.97,.74];
const trafficShares = [.48,.24,.14,.085,.055];
const pathShares = [.37,.25,.16,.13,.09];

function split(total, shares) {
  const values = shares.map(share => Math.floor(total * share));
  values[0] += total - values.reduce((a,b) => a+b,0);
  return values;
}
function database(org) {
  if (org.empty) return { hasForms:false, traffic:[], leads:[], outcomes:[], projects:[], activity:[] };
  const traffic = [], leads = [], outcomes = [];
  for (let index = 0; index < 730; index++) {
    const age = 729 - index;
    const date = offset(TODAY, -age);
    const wave = 90 + [15,-7,18,42,-16,28,20,-23,46,-8,13][index % 11] + Math.floor(index/19) + Math.sin(index / 2.8) * 15;
    const recentLift = age < 30 ? 1.16 : 1;
    const sessions = Math.round(org.scale * wave * weekdayWave[index % 7] * recentLift);
    const channels = split(sessions, trafficShares), paths = split(sessions, pathShares);
    const devices = split(sessions, [.68,.29,.03]);
    traffic.push({ date, sessions, channels, paths, devices });
    const leadCount = Math.floor(sessions * .015) + (index % 5 < 3 ? 1 : 0);
    for (let j = 0; j < leadCount; j++) {
      const n = index * 5 + j;
      const sourceIndex = [0,1,0,2,1,0,3,2,0,1,4][n % 11];
      const pathIndex = [0,1,1,2,3,0,2,4][n % 8];
      const service = org.services[n % org.services.length];
      const name = first[(n + Math.floor(n / 5)) % first.length] + ' ' + last[(n * 7 + Math.floor(n / 6)) % last.length];
      const detail = (sourceIndex === 0 ? n % 7 !== 0 : n % 3 !== 0);
      const field = { trade:'Our suburb is New Farm.', venue:'Our guest count is 85.', shop:'The quantity we need is 12.' }[org.kind];
      const long = n % 5 < 3 ? ' We would appreciate an initial quote and an idea of your current availability.' : '';
      const message = 'Hi, I’m getting in touch about ' + service.toLowerCase() + '.' + (detail ? ' ' + field : '') + long;
      const spam = n % 71 === 12;
      leads.push({id: org.id + '-' + n, date, name, email:name.toLowerCase().replace(' ','.') + '@example.com', phone:'', service,
        source:CHANNELS[sourceIndex], page:org.paths[pathIndex], message, detail, spam,
        status:spam ? 'Spam' : n % 9 < 3 || age < 4 ? 'New' : ['Reviewed','Contacted','Qualified'][n % 3], notes:[]});
    }
    if (org.outcome === 'Bookings' && index % 7 === 1) {
      const lead = leads.at(-1);
      if (lead?.date === date && !lead.spam) outcomes.push({id:'B-' + (index + 101), date, label:lead.service, amount: index % 2 ? 1480 : 1950, leadId:lead.id});
    }
    if (org.outcome === 'Orders') for (let j = 0; j < Math.floor(sessions / 43); j++) {
      outcomes.push({id:'O-' + (index + 1000) + '-' + j, date, label:['Oak desk lamp','Linen pendant','Studio side table'][ (index+j) % 3], amount:[149,229,389][(index+j)%3]});
    }
  }
  return {hasForms:true, traffic, leads:leads.reverse(), outcomes:outcomes.reverse(), projects:[
    {id:'maintenance', title:'Website care and optimisation', stage:'In progress', progress:67, milestones:['Monthly site review','Review priority pages','Publish updates'], done:2},
    {id:'form-review', title:'Website enquiry form review', stage:'Completed', progress:100, milestones:['Review submission fields','Validate confirmation flow'], done:2}
  ], activity:[
    {date:'2026-11-20', title:'Website care review completed', detail:'Quack Studios logged a monthly website review.'},
    {date:'2026-11-17', title:'Enquiry form review completed', detail:'Website enquiry form and confirmation flow reviewed.'},
    {date:'2026-11-12', title:'Performance report prepared', detail:'October reporting was added to the workspace.'}
  ]};
}

const KEY = 'quack-portal-demo-v1';
const cache = new Map();
let saved = {};
try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch {}
function persist() {
  try { localStorage.setItem(KEY, JSON.stringify(saved)); }
  catch { throw new Error('Your browser could not save the change.'); }
}
function update(name, value) {
  const previous = saved;
  saved = { ...saved, [name]: value };
  try { persist(); } catch (error) { saved = previous; throw error; }
}
export const demo = {
  organisations: () => [...organisations, ...(saved.organisations || [])],
  get(id) {
    const org = this.organisations().find(item => item.id === id);
    if (!org) throw new Error('Workspace unavailable.');
    if (!cache.has(id)) cache.set(id, database(org));
    const data = cache.get(id), patches = saved.leads?.[id] || {};
    return {...data, leads:data.leads.map(lead => patches[lead.id] ? {...lead, ...patches[lead.id]} : lead)};
  },
  profile(org) { return saved.profiles?.[org.id] || { required:PROFILES[org.kind].field, reviewThreshold:3, minSource:7 }; },
  saveProfile(id, profile) { update('profiles', {...saved.profiles, [id]:profile}); },
  saveLead(id, leadId, patch) {
    const orgLeads = saved.leads?.[id] || {};
    update('leads', {...saved.leads, [id]:{...orgLeads,[leadId]:{...orgLeads[leadId],...patch}}});
  },
  requests(id) { return saved.requests?.[id] || []; },
  request(id, fields) {
    const item = {...fields, id:crypto.randomUUID(), status:'Submitted', createdAt:new Date().toISOString(), replies:[]};
    update('requests', {...saved.requests,[id]:[item,...this.requests(id)]});
    return item;
  },
  updateRequest(id, requestId, patch) {
    update('requests', {...saved.requests,[id]:this.requests(id).map(item => item.id === requestId ? {...item,...patch} : item)});
  },
  onboard(fields) {
    const id = 'workspace-' + crypto.randomUUID();
    const initials = fields.name.trim().split(/\s+/).slice(0,2).map(word=>word[0].toUpperCase()).join('');
    update('organisations', [...(saved.organisations || []), {...fields, id, initials, plan:'No active services', empty:true, paths:[], services:[]}]);
    return id;
  },
  getPreference(key) { return saved.preferences?.[key]; },
  setPreference(key, value) { update('preferences', {...saved.preferences,[key]:value}); },
  audit(id, action, target) {
    update('audit', [{id,action,target,at:new Date().toISOString()},...(saved.audit || [])].slice(0,150));
  },
  history(id) { return (saved.audit || []).filter(event => event.id === id); }
};
