import { authorityBand, indexScore, labMetrics, labValue, lighthouseCategories, lighthouseScore, spamBand } from './audit-metrics.mjs';
import { proDialog } from './audit-pro.mjs';
import { auditChapters as chapters, band, captureKeys, gradeLabels, gradeTone, scoreLabel, imageSource, referringDomains, roadmap, scoreReport, validRectangle, viewNames } from './audit-model.mjs';
import { add, button, el, frame, h, link, meta, p, place, title } from './audit-dom.mjs';

const number = value => String(value).padStart(2, '0');
const format = value => value ?? 'N/A';
const heading = (text, description) => add(el('header', 'chapter-head'), title(text), p(description));
const detail = (label, content) => add(el('div', 'detail'), el('h4', '', label), p(content));
const buttons = (...items) => add(el('div', 'controls'), ...items);
const readout = (value, label) => add(el('div', 'readout'), el('dt', '', label), el('dd', '', format(value)));

function screenshot(report, key) {
  const img = el('img');
  img.src = imageSource(report, key);
  img.alt = viewNames[key] + ' website capture';
  if (report.images[key]?.width) {
    img.width = report.images[key].width;
    img.height = report.images[key].height;
  }
  return img;
}

function cover(report, begin) {
  const captures = captureKeys(report);
  const desktop = captures.find(key => key !== 'mobile') ?? captures[0];
  const headline = add(title('Website'), el('em', '', 'Experience Audit'));
  const introduction = add(el('div', 'cover-copy'), headline,
    p('An evidence-led review of how your website communicates, performs and supports the decisions that matter.'),
    add(el('div', 'prepared'), meta('Prepared for'), h(report.client_name), meta(report.website_url)),
    button('Begin the audit', 'primary', begin));
  const art = el('div', 'cover-art');
  if (desktop) {
    const capture = add(el('figure', 'cover-browser'), screenshot(report, desktop),
      add(el('figcaption'), el('span', '', viewNames[desktop] + ' capture')));
    art.append(capture);
    if (desktop !== 'mobile' && captures.includes('mobile')) art.append(add(el('div', 'cover-mobile'), screenshot(report, 'mobile')));
  } else art.append(p('This report presents written and measured evidence.'));
  const scope = add(el('dl', 'cover-scope'), readout(20, 'Assessment criteria'), readout(captures.length, 'Captured views'),
    readout(report.audit_date, 'Report date'));
  return add(el('div', 'cover'), add(el('div', 'cover-grid'), introduction, art), scope,
    ...(report.fixture ? [meta('Demonstration report. Manually prepared analysis, original captures and historical measurements.')] : []));
}

function executive(report, scores) {
  const { categories, overall, count, weight, provisional } = scores;
  const [status, tone] = band(overall);
  const feature = add(el('div', 'score-feature'), meta('Weighted experience score'),
    add(el('div', 'score-big ' + tone, format(overall)), ...(overall === null ? [] : [el('small', '', ' / 100')])),
    el('strong', 'score-band ' + tone, status), p(report.strategy.executive_summary),
    ...(report.strategy.overall_assessment ? [detail('Overall assessment',report.strategy.overall_assessment)] : []),
    meta((provisional ? 'Provisional · ' : '') + count + '/20 checks assessed · ' + weight + '% of weighting assessed'));
  const ledger = add(el('div', 'ledger'), h('Six dimensions'));
  for (const category of categories) {
    const row = add(el('div', 'score-row'), add(el('div'), el('strong', '', category.name),
      meta(category.weight + '% weight · ' + (category.count === undefined ? 'Mobile Lighthouse' : category.count + '/4 checks'))),
      el('span', 'score-value ' + band(category.score)[1], category.score === null ? 'N/A' : category.score + '/100'));
    if (category.score !== null) {
      const fill = el('span', band(category.score)[1]);
      fill.style.width = category.score + '%';
      row.append(add(el('div', 'track'), fill));
    }
    ledger.append(row);
  }
  return add(el('div'), heading('The opportunity at a glance.', 'How the site supports customer decisions across six weighted dimensions.'),
    add(el('div', 'score-grid'), feature, ledger),
    add(el('div', 'paired ruled'), detail('Strongest asset', report.strategy.strength), detail('Biggest opportunity', report.strategy.opportunity)));
}

function scoring(report, scores) {
  const groups = scores.categories.filter(category => category.checks);
  const names = new Map((report.evidence ?? []).map(source => [source.id,source.label]));
  const overview = el('nav','rubric-index');
  overview.setAttribute('aria-label','Assessment categories');
  const sections = groups.map(category => {
    const [status,tone] = band(category.score);
    const section = el('section','rubric-section');
    section.id = 'scoring-' + category.key;
    const categoryTitle = el('h2','',category.name);
    categoryTitle.tabIndex = -1;
    const jump = link(category.name,'#'+section.id,'rubric-index-link');
    jump.append(el('strong','score-value '+tone,scoreLabel(category.score)),
      meta(category.weight+'% weight · '+category.count+'/4 assessed'));
    jump.addEventListener('click',event => {
      event.preventDefault();
      categoryTitle.focus({preventScroll:true});
      section.scrollIntoView({block:'start'});
    });
    overview.append(jump);
    section.append(add(el('header','rubric-section-head'),categoryTitle,
      add(el('div','rubric-category-score'),el('strong','score-value '+tone,scoreLabel(category.score)),meta(status))));
    for (const [key,label] of category.checks) {
      const item = report.strategy.rubric[category.key][key];
      const grade = add(el('div','rubric-grade'),el('strong','grade '+gradeTone(item.score),scoreLabel(item.score,4)),
        meta(gradeLabels[item.score] ?? 'Unassessed'));
      const row = add(el('article','rubric-row'),h(label),grade,add(el('div','rubric-reason'),p(item.evidence)));
      const references = (item.evidence_ids ?? []).map(id=>names.get(id)).filter(Boolean);
      if (item.observation || item.quotes?.length || references.length) {
        row.append(add(el('details','rubric-support'),el('summary','','Supporting evidence'),
          ...(item.observation ? [p(item.observation)] : []),
          ...(item.quotes ?? []).map(quote=>add(el('blockquote'),p(quote.text),
            ...(names.has(quote.evidence_id) ? [el('cite','meta',names.get(quote.evidence_id))] : []))),
          ...(references.length ? [add(el('ul','rubric-sources'),...references.map(name=>el('li','',name)))] : [])));
      }
      section.append(row);
    }
    return section;
  });
  const methodology = add(el('aside','rubric-method'),h('How to read the scores'),
    p('Each criterion is graded from 0 to 4. Category scores are out of 100 and contribute different weights to the overall score. Criteria without enough evidence are marked N/A and left out.'),
    add(el('details','rubric-support'),el('summary','','Detailed scoring methodology'),
      p('V4 uses at least two assessed criteria per editorial category. The category score is the mean grade multiplied by 25, rounded half up. Mobile Lighthouse supplies the 10% performance category. The overall score is the weighted mean across the assessed categories, rounded half up. A score is provisional when any criterion or category weight is unassessed.')));
  return add(el('div','scoring-chapter'),heading('Every score has a reason.','Review the five assessment categories and the evidence behind each result.'),
    overview,...sections,methodology);
}

function visual(report, keyFromUrl, updateView) {
  const keys = captureKeys(report);
  const area = add(el('div'), heading('Through a customer’s eyes.', 'Match each numbered finding to the relevant areas of the original capture.'));
  if (!keys.length) return add(area, add(el('aside', 'note'), p('No screenshot captures are available for this report.'), ...report.strategy.limitations.map(p)));
  let selected = keys.includes(keyFromUrl) ? keyFromUrl : keys[0];
  let showBoxes = true;
  let active = -1;
  const tabs = el('nav','tabs');
  tabs.setAttribute('aria-label','Captured views');
  const contents = el('div','evidence-content');
  const dialog = el('dialog','zoom-dialog');
  dialog.setAttribute('aria-label','Expanded screenshot');
  const zoomBody = el('div');
  dialog.append(buttons(button('Close enlarged view','quiet',()=>dialog.close())),zoomBody);
  area.append(tabs,contents,dialog);
  for (const key of keys) {
    const tab = button(viewNames[key],'quiet',()=>{
      selected=key;
      active=-1;
      updateView(key);
      refresh();
    });
    tab.dataset.view=key;
    tabs.append(tab);
  }
  function captureEvidence(key) {
    const review=report.strategy.screenshot_reviews[key];
    const annotations=(report.strategy.reviewed_annotations ?? []).filter(item=>item.image_id===key && validRectangle(item) &&
      (report.fixture ? ['manual_demo','verified'].includes(item.verification) :
        item.verification==='verified' && item.image_hash===report.images[key].sha256));
    const findings=review.findings ?? annotations;
    const indexFor=box=>findings.findIndex(finding=>finding.id ? finding.id===box.finding_id : finding===box || report.fixture && finding.label===box.label);
    return {review,annotations,findings,indexFor};
  }
  function refresh() {
    for (const tab of tabs.children) tab.setAttribute('aria-pressed',String(tab.dataset.view===selected));
    const {review,annotations,findings,indexFor}=captureEvidence(selected);
    let overlays=[];
    const entries=[];
    const titles=[];
    const tools=buttons();
    function choose(index) {
      active=index;
      for (const [i,overlay] of overlays) overlay.setAttribute('aria-pressed',String(index===i));
      entries.forEach((entry,i)=>entry.classList.toggle('selected',i===index));
      titles.forEach((title,i)=>title.setAttribute('aria-pressed',String(i===index)));
    }
    function stage(zoom=false) {
      const image=add(el('div','image-stage'+(selected==='mobile'?' portrait':'')),screenshot(report,selected));
      annotations.forEach(box=>{
        const index=indexFor(box);
        if (index<0) return;
        const control=place(button('','hotspot',()=>{
          choose(index);
          if (zoom) dialog.close();
          titles[index].focus();
          entries[index].scrollIntoView({block:'nearest'});
        }),box);
        control.dataset.number=String(index+1);
        control.title=box.label || findings[index].label;
        control.setAttribute('aria-label','Finding '+(index+1)+' · '+control.title);
        control.hidden=!showBoxes;
        control.dataset.zoom=String(zoom);
        overlays.push([index,control]);
        image.append(control);
      });
      return image;
    }
    const toggle=button(showBoxes?'Hide annotations':'Show annotations','quiet',()=>{
      showBoxes=!showBoxes;
      updateVisibility();
    });
    function updateVisibility() {
      toggle.textContent=showBoxes?'Hide annotations':'Show annotations';
      toggle.setAttribute('aria-pressed',String(showBoxes));
      overlays.forEach(([,control])=>control.hidden=!showBoxes);
    }
    if (annotations.length) tools.append(toggle);
    tools.append(button('Enlarge capture','quiet',()=>{
      overlays=overlays.filter(([,control])=>control.dataset.zoom==='false');
      zoomBody.replaceChildren(stage(true));
      choose(active);
      dialog.showModal();
    }));
    const screen=add(el('figure','evidence-screen'),add(el('div','screen-top'),el('strong','',viewNames[selected]+' capture'),tools),
      stage(),add(el('figcaption'),meta(review.url)));
    const writing=add(el('div','evidence-writing'),h('Findings'));
    for (const [index,finding] of findings.entries()) {
      const name=button('','finding-button',()=>{
        showBoxes=true;
        updateVisibility();
        choose(index);
        overlays.find(([i,control])=>i===index && control.dataset.zoom==='false')?.[1].scrollIntoView({block:'nearest'});
      });
      const linked=annotations.filter(box=>indexFor(box)===index).length;
      name.append(el('span','finding-number',index+1),el('span','',finding.label));
      const header=add(el('h4'),name);
      if (!linked) name.disabled=true;
      const supplementary=[...(finding.rationale?[detail('Rationale',finding.rationale)]:[]),
        ...(finding.validation?[detail('How to validate',finding.validation)]:[]),
        ...(finding.limitation?[detail('Limitation',finding.limitation)]:[])];
      const entry=add(el('article','finding'),header,p(finding.observation),
        ...(finding.significance?[p(finding.significance)]:[]),detail('Recommended next step',finding.recommendation),
        ...(supplementary.length?[add(el('details','rubric-support'),el('summary','','Additional context'),...supplementary)]:[]));
      titles.push(name);
      entries.push(entry);
      writing.append(entry);
    }
    if (!findings.length) writing.append(p('No individual findings were recorded for this capture.'));
    const overview=add(el('section','capture-overview'),h('Capture summary'),detail('What we observed',review.observation),
      detail('Why it matters',review.significance),detail('Recommended next step',review.action));
    contents.replaceChildren(add(el('div','evidence-grid'),screen,writing),overview);
    updateVisibility();
    choose(active);
  }
  refresh();
  const print=el('div','print-captures');
  for (const key of keys) {
    const {review,annotations,findings,indexFor}=captureEvidence(key);
    const printStage=add(el('div','image-stage print-stage'),screenshot(report,key));
    for (const box of annotations) {
      const index=indexFor(box);
      if (index<0) continue;
      const mark=place(el('span','hotspot'),box);
      mark.dataset.number=index+1;
      mark.setAttribute('aria-hidden','true');
      printStage.append(mark);
    }
    const printFindings=findings.map((item,index)=>add(el('div','detail'),h((index+1)+' · '+item.label),
      p(item.observation),...(item.significance?[p(item.significance)]:[]),p(item.recommendation),
      ...(item.rationale?[detail('Rationale',item.rationale)]:[]),
      ...(item.validation?[detail('How to validate',item.validation)]:[]),
      ...(item.limitation?[detail('Limitation',item.limitation)]:[])));
    print.append(add(el('article','print-capture'),h(viewNames[key]),printStage,meta(review.url),
      detail('Observation',review.observation),detail('Significance',review.significance),detail('Action',review.action),...printFindings));
  }
  return add(area,print);
}

function strategy(report) {
  const result = add(el('div'), heading('Make the brand work harder.', 'Explore the decisions your site asks visitors to make and what can make each one easier.'));
  const items = report.consultant_insights;
  if (items.length) {
    const tabs = el('div', 'strategy-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Brand and messaging findings');
    const panels = [];
    const controls = items.map((item, index) => {
      const tab = button(item.domain, 'strategy-tab', () => select(index));
      tab.id = 'strategy-tab-' + index;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-controls', 'strategy-finding-' + index);
      tabs.append(tab);
      const panel = add(el('article', 'insight'),
        add(el('div', 'insight-reading'), meta('Finding ' + number(index + 1) + ' / ' + number(items.length)),
          el('h2', '', item.title), p(item.analysis)),
        add(el('div', 'insight-action'), detail('Recommended move', item.action),
          detail('How to validate', item.validation),
          ...(item.limitation ? [meta(item.limitation)] : []),
          ...(item.evidence_ids?.length ? [meta('Evidence · ' + item.evidence_ids.join(', '))] : [])));
      panel.id = 'strategy-finding-' + index;
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', tab.id);
      panel.tabIndex = 0;
      panels.push(panel);
      tab.addEventListener('keydown', event => {
        const offsets = { ArrowLeft: -1, ArrowRight: 1 };
        if (!Object.hasOwn(offsets, event.key) && !['Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const target = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : (index + offsets[event.key] + items.length) % items.length;
        select(target);
        controls[target].focus();
      });
      return tab;
    });
    function select(index) {
      controls.forEach((tab, i) => {
        tab.setAttribute('aria-selected', String(i === index));
        tab.tabIndex = i === index ? 0 : -1;
        panels[i].hidden = i !== index;
      });
    }
    select(0);
    result.append(add(el('section', 'strategy-deck'), tabs, ...panels));
  } else result.append(p('Explore findings in the visual and technical chapters.'));
  for (const item of report.marketing.rewrites) {
    const compare = (label, copy, className) => add(el('div', 'copy-side ' + className), el('h4', '', label), el('blockquote', '', copy));
    result.append(add(el('section', 'rewrite'), h(item.element),
      add(el('div', 'copy-compare'), compare('Existing copy', item.existing, 'copy-original'),
        compare('Suggested copy', item.suggested, 'copy-suggested')),
      add(el('details', 'copy-rationale'), el('summary', '', 'Why this change?'), p(item.reason))));
  }
  if (report.marketing.journey) {
    const steps = el('ol', 'journey');
    for (const step of report.marketing.journey.split(' → ')) steps.append(el('li', '', step));
    result.append(add(el('section', 'journey-block'), h('Customer decision journey'), steps));
  }
  const commentary = report.strategy.commentary ?? {};
  for (const [key,label] of [['branding','Branding'],['messaging','Messaging'],['conversion','Conversion and lead generation']]) {
    if (commentary[key]) result.append(detail(label,commentary[key]));
  }
  return result;
}

function metricCell(metric) {
  return add(el('div','metric-value ' + metric.tone),el('strong','',metric.value),el('small','',metric.status));
}

function metricRow(label,description,mobile,desktop) {
  const definition = add(el('th'),el('strong','',label),p(description));
  definition.scope = 'row';
  return add(el('tr'),definition,add(el('td'),metricCell(mobile)),add(el('td'),metricCell(desktop)));
}

function backlinkPanel(offpage, openPro) {
  const count = value => Number.isSafeInteger(value) ? new Intl.NumberFormat('en-AU').format(value) : null;
  const scored = (value,label,band) => {
    const item = readout(indexScore(value),label);
    if (band && value != null) item.lastChild.append(metricCell({value:'',status:band[0],tone:band[1]}));
    return item;
  };
  const panel = add(el('section','technical-panel backlink-panel'),h('Backlinks'),meta('Crawly independent index'),
    add(el('dl','metric-list'),readout(count(offpage?.total_links),'Indexed backlinks'),readout(count(offpage?.referring_domains),'Referring domains'),
      scored(offpage?.authority_score,'Domain authority score',authorityBand(offpage?.authority_score)),
      scored(offpage?.spam_score,'Spam score',spamBand(offpage?.spam_risk))),
    add(el('details','scope-details'),el('summary','','About authority and spam scores'),
      detail('Domain authority score','Crawly estimates a website’s relative authority from its backlink profile. Higher scores generally indicate a stronger link profile.'),
      detail('Spam score','Crawly estimates potentially risky patterns in the backlink profile. Lower scores generally indicate fewer concerning signals.'),
      p('These third-party estimates use a 0–100 scale. Google ranking metrics and penalties are assessed separately.')));
  if (offpage?.coverage) panel.append(p(offpage.coverage));
  if (offpage?.total_links === 0) panel.append(p('Crawly found zero links in its index for this lookup. The index covers a subset of the web.'));
  const rows = referringDomains(offpage).slice(0,3);
  if (rows.length) {
    const hasSourceUrl = rows.some(row => row.source_url);
    const cols = [
      ['Referring domain',row => row.source_domain],
      ...(hasSourceUrl ? [['Source page',row => row.source_url && /^https?:\/\//i.test(row.source_url)
        ? link(row.source_url,row.source_url,'backlink-source') : 'N/A']] : []),
      ...[['Links','link_count',count],['Domain rating','domain_rating',indexScore],['PageRank rank','pagerank_rank',count],['Harmonic rank','harmonic_rank',count],['Quality','quality_rating',value=>value]]
        .filter(([,key]) => rows.some(row => row[key] != null)).map(([label,key,format]) => [label,row=>format(row[key]) ?? 'N/A']),
      ...(rows.some(row=>row.is_toxic || row.is_suspicious) ? [['Provider flags',row=>row.is_toxic ? 'Toxic' : row.is_suspicious ? 'Suspicious' : '—']] : [])
    ];
    const cells = (tag,values) => add(el('tr'),...values.map(value => typeof value === 'string' ? el(tag,'',value) : add(el(tag),value)));
    panel.append(h(hasSourceUrl ? 'Top backlink sources' : 'Top referring domains'),
      add(el('div','technical-table'),add(el('table'),add(el('thead'),cells('th',cols.map(([label])=>label))),
        add(el('tbody'),...rows.map(row=>cells('td',cols.map(([,read])=>read(row))))))));
  } else if (offpage?.total_links !== 0) panel.append(p('This report has no verified referring-domain records to show.'));
  const lockedCount = Math.max(0,Math.min(5,offpage?.locked_count ?? 0));
  const lock = el('div','backlink-upgrade');
  if (lockedCount) {
    const specimen = el('div','technical-specimen');
    specimen.setAttribute('aria-hidden','true');
    for (let i=0;i<lockedCount;i++) specimen.append(add(el('div','specimen-row'),el('span','specimen-medium'),el('span'),el('span')));
    lock.append(specimen);
  }
  lock.append(add(el('div','technical-glass'),h('See the full picture.'),
    p('Request a deeper analysis of your backlink profile, referring domains and opportunities to strengthen search visibility.'),
    ...(lockedCount ? [meta(lockedCount + (lockedCount === 1 ? ' additional source available' : ' additional sources available'))] : []),
    button('Request a Pro Audit','primary',() => openPro('backlinks'))));
  return add(panel,lock);
}

function technical(report, openPro) {
  const {mobile,desktop,offpage} = report.measured_evidence;
  const readings = Object.entries(lighthouseCategories).map(([key,[label,description]]) =>
    metricRow(label,description,lighthouseScore(mobile?.[key]),lighthouseScore(desktop?.[key])));
  const labRows = Object.entries(labMetrics).filter(([key]) => !['speed_index_ms','tti_ms'].includes(key) || mobile?.[key] != null || desktop?.[key] != null)
    .map(([key,[label,description]]) => metricRow(label,description,labValue(key,mobile?.[key],'mobile'),labValue(key,desktop?.[key],'desktop')));
  const table = rows => add(el('div','technical-table'),add(el('table'),add(el('thead'),add(el('tr'),
    ...['Metric','Mobile','Desktop'].map(label => el('th','',label)))),add(el('tbody'),...rows)));
  const performance = add(el('section','technical-panel'),h('Lighthouse scores'),table(readings),h('Page-load lab measurements'),table(labRows),
    add(el('details','scope-details'),el('summary','','How to read these results'),
      p('Lighthouse uses a controlled lab test. Scores of 90–100 are good, 50–89 need improvement and 0–49 are poor. The LCP, FCP and CLS comparisons use general experience benchmarks. TBT and Speed Index use device-specific Lighthouse lab benchmarks.')),
    ...(report.strategy.commentary?.performance ? [detail('Performance analysis',report.strategy.commentary.performance)] : []),
    ...[mobile,desktop].flatMap((data,index) => data?.measured_at ?
      [meta((index===0 ? 'Mobile' : 'Desktop') + ' provider run · ' + data.status + ' · ' + data.measured_at)] : []));
  const visibility = backlinkPanel(offpage,openPro);
  for (const [key,label] of [['seo','SEO recommendations'],['backlinks','Backlink analysis']]) {
    if (report.strategy.commentary?.[key]) visibility.append(detail(label,report.strategy.commentary[key]));
  }
  for (const correction of report.corrections ?? []) {
    (correction.section === 'offpage' ? visibility : performance).append(
      detail('Manually verified correction · ' + correction.section,correction.reason),
      meta('Source · ' + correction.source_url + ' · ' + new Date(correction.recorded_at).toLocaleDateString('en-AU')));
  }
  return add(el('div'),heading('A healthier foundation.','Lab measurements and search diagnostics from the pages in scope.'),
    add(el('div','technical-grid'),performance,visibility));
}

function comprehensiveAudit(report, openPro) {
  const keys = captureKeys(report);
  const capture = keys.find(key => key !== 'mobile') ?? keys[0];
  const video = add(el('div', 'premiere-video'),
    add(el('div', 'premiere-screen'), ...(capture ? [screenshot(report, capture)] : [])),
    add(el('div', 'premiere-caption'), el('h3', '', 'Personalised video walkthrough'),
      p('See the pages we would change and hear how we’d approach each improvement.')));
  video.querySelector('.premiere-screen').setAttribute('aria-hidden', 'true');
  const scope = add(el('details', 'premium-scope'), el('summary', 'quiet', 'See the proposed scope'),
    add(el('div', 'premium-scope-body'), el('h3', '', 'Your 30 / 60 / 90-day plan'),
      add(el('ol', 'plan-timeline'),
        ...[
          ['30 days', 'Tackle the most urgent fixes and establish a baseline.'],
          ['60 days', 'Work through priority improvements to key pages, content and search visibility.'],
          ['90 days', 'Review the evidence, refine what has shipped and agree on the next priorities.']
        ].map(([time, action]) => add(el('li'), el('strong', '', time), p(action)))),
      detail('Additional research', 'A closer look at your key pages, technical SEO, backlinks and competitors, subject to source coverage.')));
  scope.id = 'comprehensive-scope';
  return add(el('aside', 'comprehensive premium-surface'), add(el('div', 'comprehensive-copy'),
    el('h2', '', 'Turn this review into a plan.'),
    p('The comprehensive audit pairs a tailored 30 / 60 / 90-day plan with a personalised video walkthrough. See what to fix first, what to test, and how to measure the changes.')),
    buttons(button('Request a Pro Audit','premium-button',()=>openPro('roadmap'))),scope,video);
}

function nextSteps(report, openPro) {
  const actions = el('div', 'road');
  for (const item of roadmap(report)) {
    actions.append(add(el('article', 'roaditem'), add(el('div'), el('strong', item.priority === 'Now' ? 'priority' : '', item.priority), meta('Effort · ' + item.effort)),
      add(el('div'), h(item.title), p(item.action), ...(item.validation ? [detail('How to validate', item.validation)] : []),
        ...(item.limitation ? [meta(item.limitation)] : []), ...(item.evidence_ids?.length ? [meta('Evidence · ' + item.evidence_ids.join(', '))] : []))));
  }
  const limitations = add(el('details', 'scope-details'), el('summary', '', 'Scope and limitations'),
    ...(report.scope.context ? [
      detail('Business and audience', report.scope.context.business + ' · ' + report.scope.context.audience),
      detail('Goal and positioning', report.scope.context.goal + ' · ' + report.scope.context.positioning),
      detail('Offer and decision stage', report.scope.context.offer + ' · ' + report.scope.context.stage),
      meta('Context source · ' + report.scope.context.source)
    ] : []), ...report.strategy.limitations.map(p));
  if (report.evidence?.length) limitations.append(h('Evidence references'), add(el('ul'),
    ...report.evidence.map(source => el('li', '', source.id + ' · ' + source.label + ' (' + source.kind + ')'))));
  const roadmapColumn = add(el('div', 'roadmap-column'), h('Your priorities'), actions, limitations,
    buttons(button('Print / save report', 'quiet', () => window.print())));
  const premium = comprehensiveAudit(report,openPro);
  const header = heading('Make the next move count.', 'Start with the changes and investigations supported by the evidence.');
  return add(el('div'), header, add(el('div', 'roadmap-layout'), roadmapColumn, premium));
}

export function mountReport(root, report, { reviewUrl, preview = false, revision, submitPro } = {}) {
  document.title = report.client_name + ' | Website Experience Audit | Quack Studios';
  const scores = scoreReport(report);
  const pro = proDialog(report,revision,submitPro);
  let current = -1;
  const locationState = () => location.hash.slice(1).split('/');
  const status = el('span', 'chapter-position');
  status.setAttribute('aria-live', 'polite');
  const top = frame(root, 'Website Experience Audit', el('span', 'mode-label', preview ? 'Draft preview' : report.fixture ? 'Demo report' : 'Private report'),
    ...(reviewUrl ? [link('Review', reviewUrl)] : []));
  const main = el('main', 'report-main');
  const rail = el('nav', 'chapter-rail');
  rail.setAttribute('aria-label', 'Audit chapters');
  const panel = el('dialog', 'chapter-menu');
  panel.setAttribute('aria-label', 'Audit chapters');
  const mobileNav = el('nav');
  const open = button('Chapters', 'quiet', () => panel.showModal());
  top.querySelector('.mast-actions').append(open);
  panel.append(buttons(button('Close chapters', 'quiet', () => panel.close())), mobileNav);
  const back = button('Back', 'quiet', () => go(current - 1));
  const next = button('Continue', 'primary', () => go((current + 1) % chapters.length));
  const footer = add(el('footer', 'chapter-footer'), back, status, next);
  const scenes = [
    cover(report, () => go(1)), executive(report, scores), scoring(report, scores),
    visual(report, locationState()[1], key => history.replaceState(null, '', '#evidence/' + key)),
    strategy(report), technical(report,pro.open), nextSteps(report,pro.open)
  ].map((content, index) => {
    const scene = add(el('section', 'scene scene-' + chapters[index][0]), content);
    scene.tabIndex = -1;
    main.append(scene);
    return scene;
  });
  const navItems = chapters.map(([key, label], index) => [rail, mobileNav].map(container => {
    const control = button('', 'chapter-link', () => {
      if (panel.open) panel.close();
      go(index);
    });
    control.append(el('span', 'chapter-number', number(index + 1)), el('span', '', label));
    container.append(control);
    return control;
  }));
  root.append(add(el('div', 'report-layout'), rail, main), footer, panel, pro.dialog);
  function go(index, write = true, focus = true) {
    if (!scenes[index]) return;
    if (index === current) {
      if (focus) scenes[index].focus({ preventScroll: true });
      return;
    }
    const previous = current;
    current = index;
    scenes.forEach((scene, i) => scene.hidden = i !== index);
    const scene = scenes[index];
    scene.dataset.direction = previous > index ? 'back' : 'forward';
    if (write) history.pushState(null, '', '#' + chapters[index][0] + (index === 3
      ? '/' + (scene.querySelector('[data-view][aria-pressed="true"]')?.dataset.view ?? '') : ''));
    window.scrollTo(0, 0);
    if (focus) scene.focus({ preventScroll: true });
    navItems.forEach((items, i) => items.forEach(item => item.setAttribute('aria-current', i === index ? 'step' : 'false')));
    status.textContent = number(index + 1) + ' / ' + number(chapters.length) + ' · ' + chapters[index][1];
    back.disabled = index === 0;
    next.textContent = index === 0 ? 'Begin audit' : index === chapters.length - 1 ? 'Back to cover' : 'Continue';
  }
  const restore = focus => {
    const [chapter, view] = locationState();
    const index = Math.max(chapters.findIndex(([key]) => key === chapter), 0);
    go(index, false, focus);
    if (index === 3 && viewNames[view]) {
      const tab = [...scenes[index].querySelectorAll('[data-view]')].find(item => item.dataset.view === view);
      if (tab?.getAttribute('aria-pressed') === 'false') tab.click();
    }
  };
  window.addEventListener('popstate', () => restore(true));
  document.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || document.querySelector('dialog[open]')
      || event.target.closest?.('input, textarea, select, button, a, summary, [contenteditable]')) return;
    const direction = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (direction) {
      event.preventDefault();
      go(current + direction);
    }
  });
  restore(false);
}
