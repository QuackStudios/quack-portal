import { add, button, el, h, link, meta, p } from './audit-dom.mjs';

export function proDialog(report,revision,submit) {
  const dialog = el('dialog','pro-dialog');
  dialog.setAttribute('aria-labelledby','pro-title');
  const heading = el('h2','','Request a Pro Audit');
  heading.id = 'pro-title';
  const close = button('Close','quiet',() => dialog.close());
  const intro = add(el('header','pro-header'),heading,close);
  const details = p('Explore a deeper review of your key pages, conversion strategy, SEO, backlinks and competitors. We’ll discuss the scope, including copy recommendations, a prioritised roadmap and a video walkthrough.');
  const form = el('form','pro-form');
  const status = el('p','review-status');
  status.setAttribute('role','status');
  const submitButton = el('button','primary','Send request');
  submitButton.type = 'submit';
  for (const [key,label,max,type,required,autocomplete] of [
    ['name','Your name',120,'text',true,'name'],['email','Email',254,'email',true,'email'],
    ['phone','Phone (optional)',50,'tel',false,'tel'],['objectives','What would you like to achieve?',1400,'textarea',true],
    ['focusAreas','Areas to investigate (optional)',600,'textarea'],['message','Anything else? (optional)',2000,'textarea']
  ]) {
    const control = el(type==='textarea'?'textarea':'input');
    if (type==='textarea') control.rows = 3;
    else control.type = type;
    control.name = key;
    control.maxLength = max;
    control.required = Boolean(required);
    if (autocomplete) control.autocomplete = autocomplete;
    form.append(add(el('label','form-label'),label,control));
  }
  const consent = el('input');
  consent.type = 'checkbox';
  consent.required = true;
  form.append(add(el('label','review-check'),consent,el('span','','I agree to be contacted by Quack Studios about this request.')),
    status,submitButton);
  let source;
  let sent = false;
  form.onsubmit = async event => {
    event.preventDefault();
    if (submitButton.disabled) return;
    submitButton.disabled = true;
    status.textContent = 'Sending request…';
    status.dataset.error = 'false';
    try {
      await submit({...Object.fromEntries(new FormData(form)),revision,source,consent:consent.checked});
      sent = true;
      confirmation.hidden = false;
      form.hidden = true;
      details.hidden = true;
      confirmation.focus();
    } catch (error) {
      status.dataset.error = 'true';
      status.textContent = error.status === 404 || error.status === 401
        ? 'This report link is unavailable. Open the original link or ask Quack Studios for a new one.'
        : error.status === 429 ? 'Too many requests. Wait a minute before trying again.' : 'Your request could not be sent. Try again.';
      submitButton.disabled = false;
    }
  };
  const confirmation = add(el('div'),h('Your Pro audit request has been received.'),
    p('Our team will review your website and the areas you’d like to explore, then get in touch to discuss the next steps.'));
  confirmation.tabIndex = -1;
  confirmation.hidden = true;
  const trial = !submit ? p('The request form is available from the published private report.') : null;
  form.hidden = !submit;
  dialog.append(intro,meta(report.client_name + ' · ' + report.website_url),details,form,confirmation,...(trial?[trial]:[]));
  return {dialog,open(location) {
    source = location;
    if (!dialog.open) dialog.showModal();
    if (sent) confirmation.focus();
    else (submit ? form.elements.name : close).focus();
  }};
}

const labels = {new:'New',contacted:'Contacted',in_discussion:'In discussion',accepted:'Accepted',completed:'Completed',closed:'Closed / declined'};

export async function mountProDesk(root,api) {
  const content = el('section','review-main');
  const heading = el('h1','','Pro audit enquiries');
  const entries = el('div','editor-sections');
  const paging = el('div','controls');
  root.append(add(content,heading,entries,paging));
  let page = 1;
  async function load() {
    entries.replaceChildren(meta('Loading enquiries…'));
    paging.replaceChildren();
    try {
      const {requests,hasMore} = await api('/agency/audit-pro-requests?page=' + page);
      entries.replaceChildren(...(requests.length ? requests.map(record => proRequest(record,api)) : [p('No Pro audit requests have arrived.')]));
      if (page>1) paging.append(button('Previous','quiet',() => { page--; void load(); }));
      if (hasMore) paging.append(button('Next','quiet',() => { page++; void load(); }));
    } catch (error) { entries.replaceChildren(p(error.message)); }
  }
  await load();
}

function proRequest(record,api) {
  const label = () => record.business_name + ' · ' + labels[record.status];
  const summary = el('summary','',label());
  const stage = el('select');
  for (const [value,text] of Object.entries(labels)) {
    const option = el('option','',text);
    option.value = value;
    stage.append(option);
  }
  stage.value = record.status;
  const notes = el('textarea');
  notes.rows = 4;
  notes.maxLength = 3500;
  notes.value = record.notes;
  const feedback = meta('');
  feedback.setAttribute('role','status');
  const save = button('Save enquiry','primary',async () => {
    stage.disabled = notes.disabled = save.disabled = true;
    feedback.textContent = 'Saving…';
    try {
      Object.assign(record,await api('/agency/audit-pro-requests/' + record.id,{method:'PATCH',
        body:{status:stage.value,notes:notes.value,updatedAt:record.updated_at}}));
      summary.textContent = label();
      feedback.textContent = 'Enquiry saved.';
    } catch (error) { feedback.textContent = error.message; }
    finally { stage.disabled = notes.disabled = save.disabled = false; }
  });
  const view = '/orgs/' + record.org_id + '/audits/' + record.audit_id + '?revision=' + record.revision;
  return add(el('details','scope-details editorial-panel'),summary,meta(new Date(record.created_at).toLocaleString('en-AU') +
    ' · ' + (record.source === 'backlinks' ? 'Backlink section' : 'Roadmap') + ' · Revision ' + record.revision),
    p(record.contact_name + ' · ' + record.email + (record.phone ? ' · ' + record.phone : '')),
    p(record.website_url),h('Objectives'),p(record.objectives),
    ...(record.focus_areas ? [h('Focus areas'),p(record.focus_areas)] : []),
    ...(record.message ? [h('Message'),p(record.message)] : []),
    link('Open original report',view),add(el('label','form-label'),'Status',stage),
    add(el('label','form-label'),'Internal notes',notes),save,feedback);
}
