export const TODAY = '2026-11-21';
export const TIMEZONE = 'Australia/Brisbane';
export const STATUSES = ['New', 'Reviewed', 'Contacted', 'Qualified', 'Won', 'Lost', 'Spam'];
export const GRADES = ['High Potential', 'Medium Potential', 'Needs Information', 'Likely Spam'];
export const CHANNELS = ['Organic Search', 'Direct', 'Paid Search', 'Referral', 'Social'];
export const PERIODS = [7, 30, 90, 365];
export const METRICS = {
  sessions: { label: 'Website sessions', short: 'Sessions', source: 'GA4 sample', definition: 'Visits recorded in the sample GA4 dataset. One visitor may start multiple sessions.' },
  enquiries: { label: 'Website enquiries', short: 'Enquiries', source: 'Website form sample', definition: 'Unique website form submissions received in the selected period, excluding likely spam.' },
  qualified: { label: 'Qualified enquiries', short: 'Qualified', source: 'Portal qualification', definition: 'Genuine enquiries graded High Potential or Medium Potential in the selected period.' },
  rate: { label: 'Enquiry rate', short: 'Enquiry rate', source: 'GA4 + forms sample', definition: 'Genuine form enquiries divided by website sessions for the same reporting period.' },
};
export const PROFILES = {
  trade: { label: 'Local service', field: 'suburb', prompt: 'Confirm the service suburb and preferred timing.' },
  venue: { label: 'Event venue', field: 'guest count', prompt: 'Confirm the guest count and preferred event date.' },
  shop: { label: 'E-commerce', field: 'quantity', prompt: 'Confirm the product and order quantity.' },
};
export const offset = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
export const formatDate = (date, options = { day: 'numeric', month: 'short' }) => new Intl.DateTimeFormat('en-AU', { ...options, timeZone: 'UTC' }).format(new Date(date + 'T00:00:00Z'));
export function period(days, end = TODAY) {
  return { start: offset(end, 1 - days), end };
}
export const inRange = (item, range) => item.date >= range.start && item.date <= range.end;
export function qualify(lead, required) {
  if (lead.spam) return { grade: GRADES[3], reason: 'The sample form flagged this submission as spam.', next: 'Review the submission before archiving it.' };
  if (!lead.detail || !lead.message.toLowerCase().includes(required.toLowerCase())) {
    return { grade: GRADES[2], reason: 'The message does not include the configured field: ' + required + '.', next: 'Ask for ' + required + ' before progressing the enquiry.' };
  }
  return lead.message.length >= 105
    ? { grade: GRADES[0], reason: 'The requested service and ' + required + ' are included, with a detailed message.', next: 'Follow up with availability and next steps.' }
    : { grade: GRADES[1], reason: 'The message includes ' + required + ' and identifies a relevant service.', next: 'Confirm the scope before preparing a response.' };
}
export const effectiveGrade = (lead, required) => lead.override || qualify(lead, required).grade;
export const isGenuine = (lead, required) => lead.status !== 'Spam' && effectiveGrade(lead, required) !== GRADES[3];
export const isQualified = (lead, required) => isGenuine(lead, required) && GRADES.slice(0, 2).includes(effectiveGrade(lead, required));
export const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);
export const change = (current, previous) => previous > 0 && current !== null ? (current - previous) / previous : null;
export function summary(data, range, required) {
  const visits = data.traffic.filter(item => inRange(item, range));
  const leads = data.leads.filter(item => inRange(item, range) && isGenuine(item, required));
  const ga4 = data.ga4Reports?.find(item=>item.range.start<=range.start && item.range.end>=range.end);
  const exact = ga4?.range.start===range.start && ga4?.range.end===range.end;
  const sessions = data.ga4Reports ? (ga4 ? (exact ? ga4.totals.sessions : sum(visits,'sessions')) : null)
    : data.traffic.length ? sum(visits, 'sessions') : null;
  const consistent = !data.ga4Reports || ga4?.timezone===data.timezone;
  const portal=data.enquiryReports?.find(item=>item.range.start<=range.start&&item.range.end>=range.end);
  const observed=portal?.points.filter(item=>inRange(item,range));
  const enquiries=data.enquiryReports ? (portal?.available?sum(observed,'enquiries'):null) : data.hasForms?leads.length:null;
  const qualified=data.enquiryReports ? (portal?.available?sum(observed,'qualified'):null) : data.hasForms?leads.filter(lead=>isQualified(lead,required)).length:null;
  return { sessions, enquiries, qualified, rate: enquiries!=null && consistent && sessions > 0 ? enquiries / sessions : null };
}
export function series(data, range, required, metric) {
  const days = Math.round((Date.parse(range.end) - Date.parse(range.start)) / 86400000) + 1;
  if (metric === 'sessions' && !data.traffic.length && !data.ga4Reports?.length) return [];
  const step = days > 180 ? 14 : days > 45 ? 4 : 1;
  return Array.from({length: Math.ceil(days / step)}, (_, index) => {
    const start = offset(range.start, index * step);
    const end = offset(range.start, Math.min(days - 1, (index + 1) * step - 1));
    return { date: start, end, value: summary(data, {start, end}, required)[metric] };
  });
}
export function observe(data, range, required, settings) {
  const leads = data.leads.filter(lead => inRange(lead, range) && isGenuine(lead, required));
  const queue = leads.filter(lead => lead.status === 'New' && lead.date <= offset(range.end, -2));
  const observations = [];
  if (queue.length >= settings.reviewThreshold) observations.push({
    id: 'backlog', icon: 'inbox', tone: 'amber', category: 'Needs attention', title: queue.length + ' enquiries await review',
    evidence: queue.length + ' of ' + leads.length + ' enquiries in this period are still New and were submitted at least two days before the period end.',
    measurement:{count:queue.length,total:leads.length}, description: 'A review gives the team a chance to confirm the enquiry and decide who should follow up.', action: 'Review enquiries', destination: 'enquiries'
  });
  const groups = CHANNELS.map(channel => {
    const records = leads.filter(lead => lead.source === channel);
    const count = records.filter(lead => isQualified(lead, required)).length;
    return {channel, n: records.length, count, rate: count / records.length};
  }).filter(group => group.n >= settings.minSource).sort((a, b) => b.rate - a.rate);
  if (groups.length > 1 && groups[0].rate > groups.at(-1).rate + .12) {
    const first = groups[0], last = groups.at(-1);
    observations.push({id:'source', icon:'trend', tone:'green', category:'Opportunity', title: first.channel + ' brings a higher share of qualified leads',
      evidence: first.count + ' of ' + first.n + ' ' + first.channel + ' enquiries qualified, compared with ' + last.count + ' of ' + last.n + ' from ' + last.channel + '.',
      measurement:{count:first.count,total:first.n,otherCount:last.count,otherTotal:last.n}, description:'Review the messaging and services featured on the pages people find through this channel. The difference is an association within this reporting period.', action:'Explore acquisition', destination:'analytics'});
  }
  return observations;
}
