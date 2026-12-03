import { auditFields, measurementFields } from './audit-fields.mjs';
import { mountEditor } from './audit-editor.mjs';
import { auditChapters, scoreReport } from './audit-model.mjs';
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
    p('Edit the assessment, verify its evidence and preview the report before approving it.')));
  mast.querySelector('.mast-actions').prepend(el('span', 'mode-label', demo ? 'Demo review' : 'Agency only'));
  const message = el('p', 'review-status');
  message.setAttribute('role', 'status');
  function announce(text, error = false) {
    message.textContent = text;
    message.dataset.error = String(error);
  }

  function renderApproved() {
    main.replaceChildren(heading, h('Report approved'), p(demo ? 'Approved for this local demonstration.' : 'This revision can be shared privately from the controls below.'),
      ...(actions.reopen ? [button('Start a new revision','quiet',async event => {
        const control = event.currentTarget;
        control.disabled = true;
        try { await actions.reopen(revision); }
        catch (error) { announce(error.message,true); control.disabled = false; }
      }),message] : []),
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
  let showScoreIssue = false;
  if (initial.measuredEvidence) report.measured_evidence = initial.measuredEvidence;
  const preview = link('Open saved preview', actions.preview);
  if (!demo) preview.target = '_blank';
  preview.rel = 'noopener';
  preview.addEventListener('click', event => {
    if (changed || busy) {
      event.preventDefault();
      announce('Save changes before opening the preview.', true);
    }
  });
  const save = button('Save draft', 'primary', async () => {
    const issue=editors.syncScores(scoreReport(report));
    if (issue) {
      showScoreIssue=true;
      selectWorkspace('scoring');
      issue();
      announce('Resolve the highlighted criterion before saving.',true);
      return;
    }
    busy = true;
    sync();
    try {
      const record = await actions.save({ revision, strategy: report.strategy, consultant_insights: report.consultant_insights,
        marketing: report.marketing, client_name:report.client_name, context:report.scope.context,
        ...(demo ? {} : {manual_evidence:editors.manual, measured_evidence:report.measured_evidence,
          correction_details:measurements.corrections.filter(item => item.reason || item.source_url)}) });
      revision = record.revision;
      for (const image of Object.values(report.images)) {
        if (image?.src && typeof image.src==='string') image.src=image.src.replace(/revision=\d+$/,'revision='+revision);
      }
      changed = false;
      heading.querySelector('h1').textContent = report.client_name;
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
      sizes.disconnect();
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
    const score = scoreReport(report);
    const value = score.overall === null ? 'N/A' : score.overall + '/100';
    statusLine.textContent = 'Revision ' + revision + ' · ' + (busy ? 'Saving…' : changed ? 'Unsaved edits' : 'Saved draft') +
      ' · ' + value + ' · ' + score.count + '/20 assessed · ' + score.weight + '% weighting' + (score.provisional ? ' · Provisional' : '');
    root.dataset.auditDirty = String(changed || busy);
    if (!editors.syncScores(score) && showScoreIssue) {
      showScoreIssue=false;
      announce('');
    }
    save.disabled = !changed || busy;
    approve.disabled = changed || busy || checks.some(label => !label.firstElementChild.checked);
    preview.setAttribute('aria-disabled', String(changed || busy));
    for (const control of editControls) control.inert = busy;
  }
  function update() {
    changed = true;
    const current=sections.get(activeSection);
    if (current) current.button.dataset.edited='true';
    checks.forEach(label => label.firstElementChild.checked = false);
    sync();
  }
  const editor = el('div','visual-workspace');
  const editors = auditFields(report,initial.sourceEvidence ?? [],update);
  const measurements = measurementFields(report,update);
  const reviewHistory = actions.history ? mountHistory(actions.history) : null;
  const approvalTitle = h('Editorial approval');
  approvalTitle.tabIndex=-1;
  const publication = add(el('section','ruled publication-checks'),approvalTitle,...checks,approve);
  const sectionNav=el('nav','review-section-nav');
  sectionNav.setAttribute('aria-label','Audit editor sections');
  const workspaces=el('div','review-workspaces');
  const sections=new Map();
  let activeSection='introduction';
  let mountedCanvas=false;
  const content={
    introduction:[editors.introduction,editors.evidencePanel,...(reviewHistory ? [reviewHistory] : [])],
    executive:[editors.executive],
    scoring:[editors.rubric],
    evidence:[editor],
    strategy:[editors.commentary],
    technical:[editors.technical,measurements.area],
    roadmap:[editors.roadmap,publication]
  };
  for (const [id,label] of auditChapters) {
    const heading=el('h2','workspace-title',label);
    heading.tabIndex=-1;
    const panel=add(el('section','review-workspace'),heading,...content[id]);
    panel.id='editor-'+id;
    panel.setAttribute('aria-label',label);
    const control=button(label,'review-section-link',()=>selectWorkspace(id,true));
    control.setAttribute('aria-controls',panel.id);
    sectionNav.append(control);
    workspaces.append(panel);
    sections.set(id,{panel,heading,button:control});
  }
  function revealActiveSection() {
    const strip=sectionNav.getBoundingClientRect();
    const control=sections.get(activeSection).button.getBoundingClientRect();
    if (control.left<strip.left) sectionNav.scrollLeft-=strip.left-control.left;
    if (control.right>strip.right) sectionNav.scrollLeft+=control.right-strip.right;
  }
  function selectWorkspace(id, focus=false) {
    activeSection=id;
    for (const [key,{panel,button}] of sections) {
      panel.hidden=key!==id;
      button.setAttribute('aria-current',key===id?'page':'false');
    }
    if (id==='evidence' && !mountedCanvas) {
      mountEditor(editor,report,update,announce,editors);
      mountedCanvas=true;
    }
    if (id==='roadmap') editors.refreshRoadmapAdvice();
    revealActiveSection();
    if (focus) {
      const heading=sections.get(id).heading;
      heading.focus({preventScroll:true});
      heading.scrollIntoView({block:'start'});
    }
  }
  const checkPublication=button('Publication checks','quiet',()=>{
    selectWorkspace('roadmap');
    approvalTitle.focus();
    approvalTitle.scrollIntoView({block:'start'});
  });
  editControls.push(sectionNav,workspaces);
  const toolbar=add(el('div','editor-save-bar'),statusLine,message,add(el('div','controls'),save,preview,checkPublication));
  main.append(heading,toolbar,add(el('div','review-workspace-layout'),sectionNav,workspaces),confirm);
  const sizes=new ResizeObserver(()=>{
    if (!toolbar.isConnected) { sizes.disconnect(); return; }
    main.style.setProperty('--review-mast-height',mast.offsetHeight+'px');
    main.style.setProperty('--review-toolbar-height',toolbar.offsetHeight+'px');
    revealActiveSection();
  });
  sizes.observe(mast);
  sizes.observe(toolbar);
  sizes.observe(sectionNav);
  selectWorkspace(activeSection);
  sync();
  const guardUnload = event => {
    if (!root.isConnected) { window.removeEventListener('beforeunload',guardUnload); return; }
    if (changed || busy) event.preventDefault();
  };
  window.addEventListener('beforeunload', guardUnload);
}

function mountHistory(load) {
  const area = add(el('details','scope-details editorial-panel'),el('summary','','Revision history'));
  const content = el('div');
  area.append(content);
  area.ontoggle = async () => {
    if (!area.open) return;
    content.replaceChildren(meta('Loading revision history?'));
    try {
      const {revisions} = await load();
      content.replaceChildren(...(revisions.length ? revisions.map(item => {
        const entry = add(el('details','scope-details'),el('summary','','Revision ' + item.revision + ' · ' + new Date(item.captured_at).toLocaleString('en-AU')));
        entry.append(meta(item.revised_by ? 'Reviewer ' + item.revised_by : 'Baseline available when editing began'));
        entry.ontoggle = async () => {
          if (!entry.open || entry.dataset.loaded) return;
          try {
            const {payload} = await load(item.revision);
            const download = button('Download revision record','quiet',() => {
              const url = URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:'application/json'}));
              const linkNode = link('Download',url);
              linkNode.download = 'audit-revision-' + item.revision + '.json';
              linkNode.click();
              setTimeout(() => URL.revokeObjectURL(url),1000);
            });
            const corrected = new Map(payload.corrections?.map(item => [item.section,item]));
            entry.append(p(payload.strategy.executive_summary),...Object.entries(payload.measured_evidence).map(([section,data]) => {
              const details = add(el('details','scope-details'),el('summary','',section === 'offpage' ? 'Off-page measurements' : section + ' Lighthouse'));
              const list = el('dl','metric-list');
              for (const [key,value] of Object.entries(data)) {
                if (value == null || Array.isArray(value)) continue;
                list.append(add(el('div','readout'),el('dt','',key.replaceAll('_',' ')),el('dd','',String(value))));
              }
              const correction = corrected.get(section);
              return add(details,list,...(correction ? [meta('Manually verified · ' + correction.reason + ' · ' + correction.source_url)] : []));
            }),download);
            entry.dataset.loaded = 'true';
          } catch (error) { entry.append(meta(error.message)); }
        };
        return entry;
      }) : [p('The first save will retain the starting report and each subsequent edit.')]));
    } catch (error) { content.replaceChildren(meta(error.message)); }
  };
  return area;
}
