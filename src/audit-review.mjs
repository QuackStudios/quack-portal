import { mountEditor } from './audit-editor.mjs';
import { roadmap, scoreReport } from './audit-model.mjs';
import { add, button, el, frame, h, link, meta, p, title } from './audit-dom.mjs';

function mountShareControls(actions) {
  const state = meta('');
  state.setAttribute('role', 'status');
  const links = el('ul', 'review-queue');
  const created = el('div', 'detail');
  const expiry = el('select');
  for (const days of [1, 7, 30]) {
    const option = el('option', '', days === 1 ? '1 day' : days + ' days');
    option.value = days;
    expiry.append(option);
  }
  expiry.value = '7';
  const create = button('Create share link', 'primary', async () => {
    create.disabled = true;
    try {
      const result = await actions.create(Number(expiry.value));
      const address = el('input');
      address.type = 'text';
      address.readOnly = true;
      address.value = result.url;
      address.className = 'share-address';
      const copy = button('Copy link', 'quiet', async () => {
        try {
          await navigator.clipboard.writeText(address.value);
          state.textContent = 'Link copied.';
        } catch {
          address.select();
          state.textContent = 'Copy the selected link.';
        }
      });
      created.replaceChildren(add(el('label', 'form-label'), 'Copy this link now. The address is shown only once.', address), copy);
      await refresh('Link created.');
    } catch (error) {
      state.textContent = error.message;
    } finally {
      create.disabled = false;
    }
  });
  async function refresh(message = '') {
    try {
      const {shares} = await actions.list();
      links.replaceChildren(...shares.map(item => {
        const ended = item.revoked_at || Date.parse(item.expires_at) <= Date.now();
        const label = item.revoked_at ? 'Revoked' : ended ? 'Expired' : 'Active';
        const description = add(el('div'), el('strong', '', label + ' · Revision ' + item.revision),
          meta('Expires ' + new Intl.DateTimeFormat('en-AU', {dateStyle:'medium',timeStyle:'short'}).format(new Date(item.expires_at))));
        const revoke = button('Revoke link', 'quiet', async () => {
          revoke.disabled = true;
          try {
            await actions.revoke(item.id);
            if (created.querySelector('input')?.value.includes('/' + item.id + '#')) created.replaceChildren();
            await refresh('Link revoked.');
          } catch (error) {
            state.textContent = error.message;
            revoke.disabled = false;
          }
        });
        return add(el('li'), description, ...(!ended ? [revoke] : []));
      }));
      state.textContent = message || (shares.length ? '' : 'No share links issued.');
    } catch (error) {
      state.textContent = error.message;
    }
  }
  void refresh();
  return add(el('section', 'ruled share-controls'), h('Prospective client access'),
    p('Anyone with the link can read this approved revision until the link expires or you revoke it.'),
    add(el('div', 'controls'), add(el('label', 'form-label'), 'Link expires in', expiry), create), created, state, links);
}

function mountDelivery(actions) {
  const section=add(el('section','ruled share-controls'),h('Verify & send'));
  const region=el('div');
  const feedback=meta('');
  feedback.setAttribute('role','status');
  async function refresh() {
    try {
      const data=await actions.preview();
      if(!data.preview) return;
      const check=el('input');
      check.type='checkbox';
      const stagingTest=data.mode==='staging-test';
      const simulated=data.mode==='simulate'||stagingTest&&!data.stagingRecipientAllowed;
      const send=button(simulated?'Simulate send':stagingTest?'Send test email':'Send approved audit','primary',async()=>{
        send.disabled=true;
        try {
          const result=await actions.send(data.revision);
          feedback.textContent=result.state==='simulated'?'Simulation recorded. No email was sent.':
            result.state==='accepted'?'Email accepted by the provider.':result.state==='sending'?'Delivery is in progress.':
            result.state==='queued'?'Queued until Resend quota is available.':
            'Delivery failed. '+(result.errorCode||'Review the delivery history before retrying.');
          await refresh();
        } catch(error) { feedback.textContent=error.message; }
        finally { check.checked=false; send.disabled=true; }
      });
      send.disabled=true;
      check.onchange=()=>{send.disabled=!check.checked;};
      const preview=el('details');
      preview.append(el('summary','','Preview email'),p('To · '+data.preview.to),p('Subject · '+data.preview.subject));
      if (data.preview.html) {
        const frame=el('iframe','audit-mail-render');
        frame.title='Branded email preview';
        frame.setAttribute('sandbox','');
        frame.srcdoc=data.preview.html;
        preview.append(frame);
      }
      preview.append(add(el('details'),el('summary','','Plain text version'),el('pre','audit-mail-preview',data.preview.text)));
      const history=data.history.length?add(el('ul','review-queue'),...data.history.map(row=>add(el('li'),
        add(el('div'),el('strong','',row.kind==='report'?'Audit report':'Acknowledgement'),
        meta(row.state+' · '+row.mode+(row.errorCode?' · '+row.errorCode:'')),
        ...(row.retryAt?[meta('Retry after '+new Intl.DateTimeFormat('en-AU',{dateStyle:'medium',timeStyle:'short'}).format(new Date(row.retryAt)))]:[]),
        ...(row.providerId?[meta('Resend ID '+row.providerId)]:[]))))):p('No delivery attempts recorded.');
      const canSend=data.mode!=='disabled'&&!data.sentAt&&!data.archivedAt&&
        !data.history.some(row=>row.kind==='report'&&row.revision===data.revision&&row.mode===data.mode&&row.state==='simulated');
      region.replaceChildren(preview,p(data.sentAt?'The email provider accepted this report.':simulated?
        'Staging records a simulation without calling the email provider.':stagingTest?
          'This address is on the staging test allowlist. Resend will deliver a real email.':
          data.mode==='disabled'?'Audit email is disabled on this host.':'Sending requires confirmation of this approved revision.'),
        ...(canSend?[add(el('label','review-check'),check,el('span','','I checked the recipient, report revision and preview.')),send]:[]),history);
    } catch(error) { feedback.textContent=error.message; }
  }
  section.append(region,feedback);
  void refresh();
  return section;
}

function mountWorkspaceControls(actions) {
  const state = meta('');
  state.setAttribute('role','status');
  const control = el('div','controls');
  async function refresh(message = '') {
    const {link:current} = await actions.current();
    if (current) {
      const remove = button('Remove association','quiet',()=>confirm.showModal());
      const confirm = el('dialog');
      confirm.setAttribute('aria-label','Remove the workspace association');
      const confirmRemove = button('Remove association','primary',async () => {
        confirmRemove.disabled=true;
        try {
          await actions.detach(current.id);
          confirm.close();
          await refresh('Workspace association removed.');
        } catch (error) {
          confirm.close();
          state.textContent=error.message;
        } finally { confirmRemove.disabled=false; }
      });
      confirm.append(h('Remove the workspace association?'),
        p('Workspace members will lose access through their Portal. Existing private share links keep their own expiry and revocation settings.'),
        add(el('div','controls'),button('Cancel','quiet',()=>confirm.close()),confirmRemove));
      control.replaceChildren(p(current.name ?? 'Archived workspace'),remove,confirm);
    } else {
      const workspaces=await actions.workspaces();
      const select=el('select');
      select.setAttribute('aria-label','Client workspace');
      select.append(add(el('option', '', 'Select a client workspace')));
      select.options[0].value='';
      for (const workspace of workspaces) {
        const option=el('option','',workspace.name+' · '+workspace.id);
        option.value=workspace.id;
        select.append(option);
      }
      const attach=button('Associate workspace','primary',async () => {
        attach.disabled=true;
        select.disabled=true;
        try {
          await actions.attach(select.value);
          await refresh('Workspace associated.');
        } catch(error) {
          state.textContent=error.message;
          select.disabled=false;
          attach.disabled=false;
        }
      });
      attach.disabled=true;
      select.onchange=()=>attach.disabled=!select.value;
      control.replaceChildren(add(el('label','form-label'),'Client workspace',select),attach);
      if (!workspaces.length) message='Create a client workspace before associating this audit.';
    }
    state.textContent=message;
  }
  refresh().catch(error=>state.textContent=error.message);
  return add(el('section','ruled share-controls'),h('Client workspace association'),
    p('Associate this approved revision only after confirming the intended client workspace. Its members will see it under Approved reports.'),
    control,state);
}

export function mountReview(root, initial, actions) {
  let { report, revision, status } = initial;
  const demo = Boolean(report?.fixture);
  const mast = frame(root, 'Internal audit review', ...(actions.back ? [link(demo ? 'Demo report' : 'Audit queue', actions.back)] : []));
  const main = el('main', 'review-main');
  root.append(main);
  if (status === 'failed') {
    main.append(title('Analysis failed'), p(initial.name), meta('Stage · ' + initial.stage),
      p('Retry the failed stage in Make using the same audit ID. A successful retry will appear here for review.'));
    return;
  }
  const heading = add(el('div', 'review-head'), add(el('div'), title(report.client_name),
    p('Verify the findings and mark up the original captures before approving the report.')));
  mast.querySelector('.mast-actions').prepend(el('span', 'mode-label', demo ? 'Demo review' : 'Agency only'));
  const message = el('p', 'review-status');
  message.setAttribute('role', 'status');
  function announce(text, error = false) {
    message.textContent = text;
    message.dataset.error = String(error);
  }

  function renderApproved() {
    main.replaceChildren(heading, h('Report approved'), p(demo ? 'Approved for this local demonstration.' : 'This revision can be shared privately from the controls below.'),
      ...(actions.approved ? [link('Open approved report', actions.approved, 'primary')] : []),
      ...(actions.shares ? [mountShareControls(actions.shares)] : []),
      ...(actions.delivery ? [mountDelivery(actions.delivery)] : []),
      ...(actions.workspace ? [mountWorkspaceControls(actions.workspace)] : []));
  }
  if (status === 'approved') {
    renderApproved();
    return;
  }

  let changed = false;
  let busy = false;
  const score = scoreReport(report);
  const preview = link('Open saved preview', actions.preview);
  if (!demo) preview.target = '_blank';
  preview.rel = 'noopener';
  preview.addEventListener('click', event => {
    if (changed || busy) {
      event.preventDefault();
      announce('Save changes before opening the preview.', true);
    }
  });
  const save = button('Save changes', 'primary', async () => {
    busy = true;
    sync();
    try {
      const record = await actions.save({ revision, strategy: report.strategy, consultant_insights: report.consultant_insights,
        marketing: report.marketing });
      revision = record.revision;
      changed = false;
      announce('Changes saved. Open the saved preview to check revision ' + revision + '.');
    } catch (error) {
      announce(error.message, true);
    } finally {
      busy = false;
      sync();
    }
  });
  const approve = button('Approve report', 'primary', () => confirm.showModal());
  const checks = [
    'I checked the evidence, exact quotes, rubric and scope against the original sources.',
    'I checked recommendation specificity, trade-offs, duplicates and validation methods.',
    'I checked the saved preview, intended workspace, layout and any screenshot boxes.'
  ].map(text => {
    const check = el('input');
    check.type = 'checkbox';
    check.onchange = () => sync();
    return add(el('label', 'review-check'), check, el('span', '', text));
  });
  const confirm = el('dialog');
  confirm.setAttribute('aria-label', 'Confirm audit approval');
  const confirmAction = button('Confirm approval', 'primary', async () => {
    if (busy || changed || approve.disabled) return;
    busy = true;
    confirmAction.disabled = true;
    sync();
    try {
      await actions.approve(revision);
      confirm.close();
      renderApproved();
    } catch (error) {
      confirm.close();
      announce(error.message, true);
    } finally {
      busy = false;
      confirmAction.disabled = false;
      sync();
    }
  });
  confirm.append(h('Approve this revision?'),
    p(demo ? 'This saves the approved copy in the demo session.' : 'Approval saves this exact revision for viewing and private sharing.'),
    add(el('div', 'controls'), button('Keep reviewing', 'quiet', () => confirm.close()), confirmAction));
  const statusLine = meta('');
  const editControls = [];
  function sync() {
    statusLine.textContent = 'Revision ' + revision + ' · ' + (changed ? 'Unsaved edits' : 'Saved draft') + ' · ' + (score.overall ?? 'N/A') + '/100';
    save.disabled = !changed || busy;
    approve.disabled = changed || busy || checks.some(label => !label.firstElementChild.checked);
    preview.setAttribute('aria-disabled', String(changed || busy));
    for (const control of editControls) control.inert = busy;
  }
  function update() {
    changed = true;
    checks.forEach(label => label.firstElementChild.checked = false);
    sync();
  }
  const editor = el('section');
  const writing = add(el('details', 'scope-details'), el('summary', '', 'Edit written findings and recommendations'));
  const sources = add(el('details', 'scope-details'), el('summary', '', 'Check assessment evidence and priorities'),
    ...score.categories.map(category => add(el('fieldset'), el('legend', '', category.name + ' · ' + (category.score ?? 'N/A')),
      ...(category.checks ?? []).map(([key, label]) => {
        const item = report.strategy.rubric[category.key][key];
        return add(el('div', 'detail'), h(label + ' · ' + (item.score === null ? 'N/A' : item.score + '/4')), p(item.evidence),
          ...(item.evidence_ids?.length ? [meta('Evidence · ' + item.evidence_ids.join(', '))] : []));
      }))),
    ...roadmap(report).map(item => add(el('div', 'detail'), h(item.priority + ' · ' + item.title), p(item.action))));
  function fields(label, item, specs) {
    const group = add(el('fieldset'), el('legend', '', label));
    for (const [key, label, max] of specs) {
      const field = el('textarea');
      field.rows = 2;
      field.maxLength = max;
      field.value = item[key];
      field.addEventListener('input', () => { item[key] = field.value; update(); });
      group.append(add(el('label', 'form-label'), label, field));
    }
    return group;
  }
  const sourcePacket = add(el('details', 'scope-details'), el('summary', '', 'Inspect the source evidence'));
  for (const source of initial.sourceEvidence ?? []) {
    const group = add(el('details', 'scope-details'), el('summary', '', source.id + ' ? ' + source.label),
      meta([source.kind,source.image_id ?? source.url,source.measured_at].filter(Boolean).join(' ? ')),
      ...(source.visible_text ?? source.extracted_text ?? [source.detail]).filter(Boolean).map(p));
    sourcePacket.append(group);
  }
  if (sourcePacket.childElementCount > 1) sources.append(sourcePacket);
  writing.append(fields('Executive view', report.strategy, [['executive_summary', 'Summary', 3500], ['strength', 'Strength', 1000], ['opportunity', 'Opportunity', 1000]]));
  for (const [view, review] of Object.entries(report.strategy.screenshot_reviews)) {
    const viewSection = add(el('details', 'scope-details'), el('summary', '', review.url + ' · ' + view));
    viewSection.append(fields('Capture review', review, [['observation', 'Observation', 3500], ['significance', 'Significance', 3500], ['action', 'Recommended action', 3500]]));
    for (const finding of review.findings ?? []) viewSection.append(fields(finding.label, finding, [
      ['observation', 'Observation', 3500], ['significance', 'Significance', 3500], ['recommendation', 'Recommendation', 3500]]));
    writing.append(viewSection);
  }
  for (const item of report.consultant_insights) writing.append(fields(item.title, item, [['analysis', 'Analysis', 3500], ['action', 'Action', 3500], ['validation', 'Validation', 3500]]));
  for (const item of report.strategy.roadmap) writing.append(fields(item.title, item, [['action', 'Action', 3500], ...(item.validation ? [['validation', 'Validation', 3500]] : [])]));
  for (const item of report.marketing.rewrites) writing.append(fields(item.element, item, [['suggested', 'Suggested copy', 3500], ['reason', 'Reason', 3500]]));

  editControls.push(editor, writing, checks[0], checks[1], checks[2]);
  main.append(heading, statusLine, message, add(el('div', 'controls'), save, preview), add(el('div', 'ruled'), h('Screenshot annotations'), editor),
    writing, sources, add(el('section', 'ruled'), h('Editorial approval'), ...checks, approve), confirm);
  mountEditor(editor, report, update, announce);
  sync();
  window.addEventListener('beforeunload', event => {
    if (changed) event.preventDefault();
  });
}
