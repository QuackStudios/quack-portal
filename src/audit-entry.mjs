import { mountProDesk } from './audit-pro.mjs';
import { api } from './api.mjs';
import { mountReport } from './audit-report.mjs';
import { mountReview } from './audit-review.mjs';
import { add, button, el, frame, link, meta, p, title } from './audit-dom.mjs';

const root = document.querySelector('#app');
const parts = location.pathname.split('/').filter(Boolean);
const org = parts[1];
const mode = parts[2];
const id = parts[3];
const base = '/orgs/' + org;
const agencyQueue = '/agency/audits';
const reviewUrl = base + '/audit-review';
const reportsUrl = base + '/audits';
const states = { requested: 'Requested', generating: 'Analysis queued', draft: 'Ready for review', failed: 'Analysis failed', approved: 'Approved' };

function auditList(audits, destination, empty) {
  if (!audits.length) return p(empty);
  return add(el('ul', 'review-queue'), ...audits.map(item =>
    add(el('li'), add(el('div'), el('strong', '', item.name),
      meta(states[item.status] + ' · ' + new Date(item.updated_at).toLocaleDateString('en-AU'))), destination(item))));
}

async function openQueue() {
  const query = new URLSearchParams(location.search);
  const status = Object.hasOwn(states,query.get('status')) ? query.get('status') : '';
  const page = Math.max(1,Math.min(10000,Number.parseInt(query.get('page'),10)||1));
  function url(filter, page) {
    const params = new URLSearchParams({page});
    if (filter) params.set('status',filter);
    return agencyQueue + '?' + params;
  }
  const { audits,hasMore,prospectOrgId } = await api(url(status,page));
  frame(root, 'Agency audit desk', link('Back to portal', '/'));
  const filters = el('nav', 'controls');
  filters.setAttribute('aria-label','Filter audits by status');
  for (const [value,label] of [['','All'],...Object.entries(states)]) {
    const control = link(label,url(value,1),value===status ? 'primary' : 'quiet');
    if (value===status) control.setAttribute('aria-current','page');
    filters.append(control);
  }
  const list = auditList(audits, item => link('Open review','/orgs/'+item.org_id+'/audit-review/'+item.id),
    'There are no audits with this status.');
  if (audits.length) {
    [...list.children].forEach((row,index) => row.firstElementChild.append(meta(audits[index].org_id===prospectOrgId ? 'Prospect audit' : 'Workspace audit')));
  }
  root.append(add(el('main','review-main'),title('Agency audit desk'),
    p('Review audits, issue private share links and connect approved prospect audits to client workspaces.'), filters,list,
    add(el('nav','controls'),
      ...(page>1 ? [link('Previous page',url(status,page-1))] : []),
      ...(hasMore && page<10000 ? [link('Next page',url(status,page+1))] : []))));
}

async function open() {
  if (location.pathname === '/agency/audits/pro') {
    frame(root,'Agency Audit Desk',link('Back to Audit Desk','/#audit-desk'));
    return mountProDesk(root,api);
  }
  if (location.pathname === agencyQueue) return openQueue();
  if (mode === 'audits' && id === 'linked') {
    const path = reportsUrl + '/linked/' + encodeURIComponent(parts[4]);
    const {report,revision} = await api(path);
    mountReport(root,report,{revision,submitPro:body=>api(path+'/pro-request',{method:'POST',body})});
    return;
  }
  if (!id) {
    const internal = mode === 'audit-review';
    const { audits } = await api(base + '/' + mode);
    frame(root, internal ? 'Audit review' : 'Website audits', link(internal ? 'Agency audit desk' : 'Back to portal', internal ? agencyQueue : '/'));
    root.append(add(el('main', 'review-main'), title(internal ? 'Workspace audit review' : 'Website audits'),
      auditList(audits, item => link(internal ? 'Open review' : 'Read report',base + '/' + mode + '/' + (item.linked ? 'linked/' : '') + item.id),
        internal ? 'No audit drafts have arrived for this workspace.' : 'No approved audits are available for this workspace.')));
    return;
  }
  if (mode === 'audit-review' && parts[4] !== 'preview') return openAuditReview(root,org,id,agencyQueue);
  const preview = mode === 'audit-review';
  const path = preview ? reviewUrl + '/' + id + '/preview' : reportsUrl + '/' + id;
  const requested = new URLSearchParams(location.search).get('revision');
  const {report,revision} = await api(path + (requested && !preview ? '?revision=' + encodeURIComponent(requested) : ''));
  mountReport(root, report, {preview, revision, reviewUrl:preview ? reviewUrl + '/' + id : undefined,
    submitPro:preview ? undefined : body => api(path+'/pro-request',{method:'POST',body})});
}

export async function openAuditReview(root,org,id,back) {
    const path='/orgs/'+encodeURIComponent(org)+'/audit-review/'+encodeURIComponent(id);
    const reportPath='/orgs/'+encodeURIComponent(org)+'/audits/'+encodeURIComponent(id);
    const draft=await api(path);
    const details=draft.intake;
    const acknowledgement=details?.acknowledgement;
    const acknowledgementStatus={queued:'Queued',sending:'Sending',accepted:'Accepted by Resend',failed:'Needs attention',simulated:'Simulated'};
    const contact=details?add(el('section','ruled share-controls'),el('h3','','Prospect details'),
      p([details.name,details.businessName].filter(Boolean).join(' · ')),p(details.email),p(details.phone),
      p(details.websiteUrl),...(details.message?[p(details.message)]:[]),
      ...(details.consent?[meta('Audit contact consent · '+details.consent.privacyNoticeVersion)]:[]),
      ...(acknowledgement?[meta('Acknowledgement · '+acknowledgementStatus[acknowledgement.state]+
        (acknowledgement.retryAt?' · Retry after '+new Date(acknowledgement.retryAt).toLocaleString('en-AU'):'')+
        (acknowledgement.errorCode?' · '+acknowledgement.errorCode:''))]:[]),
      ...(details.makeWakeState==='failed'?[meta('Make webhook failed. The request is available for recovery.')]:[]),
      ...(details.makeWakeState==='accepted'&&!details.dispatchedAt?[meta('Make accepted the webhook. Waiting for it to claim the request.')]:[]),
      p(details.crmError?'CRM action needs attention. '+details.crmError:
        details.crmSentAt?'CRM stage updated.':details.opportunityId?'CRM opportunity linked.':'CRM link pending.'),
      ...(details.contactId?[meta('CRM contact · '+details.contactId)]:[]),...(details.opportunityId?[meta('CRM opportunity · '+details.opportunityId)]:[])):null;
    if(contact) {
      const feedback=meta('');
      feedback.setAttribute('role','status');
      if(!details.archivedAt&&['requested','failed','dispatch_exhausted','generating'].includes(draft.status)) {
        contact.append(button(draft.status==='requested'?'Send to Make':'Retry generation','quiet',async event=>{
          const control=event.currentTarget;
          control.disabled=true;
          try {
            const result=await api(path+'/request/retry',{method:'POST'});
            feedback.textContent=result.wakeAccepted===true?'Queued for Make.':'Queued for Make recovery.';
          }
          catch(error){feedback.textContent=error.message;control.disabled=false;}
        }));
      }
      if(details.canArchive) contact.append(button(details.archivedAt?'Restore request':'Archive request','quiet',async event=>{
        const control=event.currentTarget;
        control.disabled=true;
        try {await api(path+'/request/archive',{method:'PUT',body:{archived:!details.archivedAt}});location.assign(back);}
        catch(error){feedback.textContent=error.message;control.disabled=false;}
      }));
      contact.append(feedback);
    }
    if (['requested','pending_evidence','generating','dispatch_exhausted'].includes(draft.status)) {
      frame(root,'Agency audit desk',link('Back to audit desk',back));
      root.append(add(el('main','review-main'),title(draft.name),p(draft.status==='pending_evidence'?
        'Pending evidence. The request is saved and will wait for automated evidence collection.':
        states[draft.status]||'The analysis reached its retry limit.'),
        ...(contact?[contact]:[])));
      return;
    }
    mountReview(root, draft, {
      back, preview: path + '/preview', approved: reportPath,
      workspace: draft.canLinkWorkspace ? {
        current: () => api(path + '/workspace-link'),
        workspaces: async () => (await api('/me')).organisations,
        attach: workspaceId => api(path + '/workspace-link', {method:'POST',body:{workspaceId}}),
        detach: linkId => api(path + '/workspace-link', {method:'DELETE',body:{linkId}})
      } : undefined,
      shares: {
        list: () => api(path + '/shares'),
        create: days => api(path + '/shares', { method: 'POST', body: {days} }),
        revoke: id => api(path + '/shares/' + encodeURIComponent(id), { method: 'DELETE' })
      },
      delivery:details?{
        preview:()=>api(path+'/request/email'),
        send:revision=>api(path+'/request/email',{method:'POST',body:{revision,confirmed:true}})
      }:undefined,
      reopen: async revision => {
        await api(path+'/reopen',{method:'POST',body:{revision}});
        location.reload();
      },
      history: revision => api(path+'/history'+(revision ? '?revision='+revision : '')),
      save: body => api(path, { method: 'PATCH', body }),
      approve: revision => api(path + '/approve', { method: 'POST', body: { revision, evidenceChecked: true, recommendationsChecked: true, previewChecked: true } })
    });
    if(draft.proRequests) root.append(add(el('div','review-main'),link(draft.proRequests + (draft.proRequests===1 ? ' Pro enquiry' : ' Pro enquiries'),'/agency/audits/pro')));
    if(contact) root.append(add(el('div','review-main'),contact));
}

if(document.querySelector('script[src="/audit-entry.mjs"]')) void open().catch(error => {
  frame(root, 'Website audits', link('Back to portal', '/'));
  root.append(add(el('main', 'review-main'), title('Audit unavailable'),
    p(error.status === 401 ? 'Sign in to Quack Portal and reopen the audit.' : error.status === 403 || error.status === 404
      ? 'This audit is unavailable to your account.' : 'The audit could not be opened. Reload the page to try again.')));
});
