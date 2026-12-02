import test from 'node:test';
import assert from 'node:assert/strict';
import { demo } from '../src/demo.mjs';
import { change, inRange, isGenuine, isQualified, observe, offset, period, qualify, series, summary } from '../src/domain.mjs';
import { filteredLeads } from '../src/screens.mjs';

test('reporting periods use inclusive dates and non-overlapping comparisons', () => {
  const current=period(30);
  assert.deepEqual(current,{start:'2026-10-23',end:'2026-11-21'});
  assert.deepEqual(period(30,offset(current.start,-1)),{start:'2026-09-23',end:'2026-10-22'});
  assert.equal(change(5,0),null);
});
test('each demo workspace reconciles traffic, enquiry counts and chart buckets', () => {
  for (const org of demo.organisations()) {
    const data=demo.get(org.id), required=demo.profile(org).required;
    for (const days of [7,30,90,365]) {
      const range=period(days), totals=summary(data,range,required);
      const records=data.leads.filter(lead=>inRange(lead,range));
      assert.equal(totals.enquiries,records.filter(lead=>isGenuine(lead,required)).length);
      assert.equal(totals.qualified,records.filter(lead=>isQualified(lead,required)).length);
      assert.equal(totals.rate,totals.enquiries/totals.sessions);
      for (const key of ['sessions','enquiries','qualified']) {
        assert.equal(totals[key],series(data,range,required,key).reduce((sum,point)=>sum+point.value,0));
      }
    }
    for (const day of data.traffic) for (const key of ['channels','paths','devices']) {
      assert.equal(day[key].reduce((sum,value)=>sum+value,0),day.sessions);
    }
  }
});
test('qualification honours missing details, spam and human overrides', () => {
  const lead={detail:true,message:'The suburb is West End.',status:'New'};
  assert.equal(qualify(lead,'suburb').grade,'Medium Potential');
  assert.equal(qualify(lead,'date').grade,'Needs Information');
  assert.equal(qualify({...lead,spam:true},'suburb').grade,'Likely Spam');
  assert.equal(isQualified({...lead,override:'High Potential'},'date'),true);
  assert.equal(isQualified({...lead,status:'Spam'},'suburb'),false);
});
test('review insight matches the actionable queue and respects thresholds', () => {
  const org=demo.organisations()[0], data=demo.get(org.id), profile=demo.profile(org), range=period(30);
  const observations=observe(data,range,profile.required,profile);
  const filters={search:'',status:'New',aged:offset(range.end,-2)};
  const leads=data.leads.filter(lead=>inRange(lead,range));
  const count=filteredLeads({leads,filters,required:profile.required}).length;
  assert.equal(observations.find(item=>item.id==='backlog').title,count+' enquiries await review');
  assert.deepEqual(observe(data,range,profile.required,{...profile,reviewThreshold:100,minSource:100}),[]);
});
test('disconnected workspaces display unavailable metrics', () => {
  const data={hasForms:false,traffic:[],leads:[]}, range=period(30);
  assert.deepEqual(summary(data,range,'suburb'),{sessions:null,enquiries:null,qualified:null,rate:null});
  assert.deepEqual(series(data,range,'suburb','sessions'),[]);
});
test('sample commercial outcomes are scoped to workspaces and bookings have lead references', () => {
  const [trade,venue,shop]=demo.organisations();
  assert.equal(demo.get(trade.id).outcomes.length,0);
  const venueData=demo.get(venue.id);
  const leads=new Map(venueData.leads.map(lead=>[lead.id,lead]));
  assert.ok(venueData.outcomes.every(item=>leads.get(item.leadId)?.date===item.date));
  assert.ok(demo.get(shop.id).outcomes.every(item=>!item.leadId));
});
