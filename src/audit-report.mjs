import { band, captureKeys, imageSource, percent, roadmap, scoreReport, validRectangle, viewNames } from './audit-model.mjs';
import { add, button, el, frame, h, link, meta, p, place, title } from './audit-dom.mjs';

const chapters = [
  ['introduction', 'Introduction'], ['executive', 'Executive view'], ['scoring', 'Scoring evidence'],
  ['evidence', 'Visual experience'], ['strategy', 'Brand & messaging'], ['technical', 'Technical health'], ['roadmap', 'Your next steps']
];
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
    meta((provisional ? 'Provisional · ' : '') + count + '/20 checks assessed · ' + weight + '% of weighting assessed'));
  const ledger = add(el('div', 'ledger'), h('Six dimensions'));
  for (const category of categories) {
    const row = add(el('div', 'score-row'), add(el('div'), el('strong', '', category.name),
      meta(category.weight + '% weight · ' + (category.count === undefined ? 'Mobile Lighthouse' : category.count + '/4 checks'))),
      el('span', 'score-value ' + band(category.score)[1], format(category.score)));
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
  const list = el('div', 'criteria');
  const openAll = button('Expand all criteria', 'quiet', () => {
    const open = sections.some(section => !section.open);
    sections.forEach(section => section.open = open);
    updateButton();
  });
  const sections = scores.categories.filter(category => category.checks).map(category => {
    const section = add(el('details'), add(el('summary'), el('span', '', category.name),
      meta(category.weight + '% weight · ' + category.count + '/4 assessed'), el('strong', '', format(category.score))));
    for (const [key, label] of category.checks) {
      const item = report.strategy.rubric[category.key][key];
      section.append(add(el('div', 'criterion'), add(el('div'), h(label), p(item.evidence),
        ...(item.evidence_ids?.length ? [meta('Evidence · ' + item.evidence_ids.join(', '))] : [])),
        el('strong', 'grade', item.score === null ? 'N/A' : item.score + '/4')));
    }
    section.addEventListener('toggle', () => updateButton());
    return section;
  });
  function updateButton() {
    openAll.textContent = sections.every(section => section.open) ? 'Collapse all criteria' : 'Expand all criteria';
  }
  list.append(...sections);
  return add(el('div'), heading('Every score has a reason.', 'Explore the evidence for each of the 20 V4 assessment criteria.'),
    buttons(openAll), list, add(el('aside', 'note'), h('How the score is calculated'),
      p('Ratings run from 0 (demonstrated severe failure) to 4 (affirmative evidence of exceptional execution). A category needs two assessed checks. Its score is the mean multiplied by 25 and rounded half up. Mobile Lighthouse supplies the 10% performance category. The overall score uses the assessed category weights and rounds half up. Unassessed checks and categories are excluded.')));
}

function visual(report, keyFromUrl, updateView) {
  const keys = captureKeys(report);
  const area = add(el('div'), heading('Through a customer’s eyes.', 'Inspect the original captures and read what each view reveals about the experience.'));
  if (!keys.length) return add(area, add(el('aside', 'note'), p('No screenshot captures are available for this report.'), ...report.strategy.limitations.map(p)));
  let selected = keys.includes(keyFromUrl) ? keyFromUrl : keys[0];
  let showBoxes = true;
  let active = -1;
  const tabs = el('nav', 'tabs');
  tabs.setAttribute('aria-label', 'Captured views');
  const contents = el('div', 'evidence-content');
  const dialog = el('dialog', 'zoom-dialog');
  dialog.setAttribute('aria-label', 'Expanded screenshot');
  const close = button('Close enlarged view', 'quiet', () => dialog.close());
  const zoomBody = el('div');
  dialog.append(buttons(close), zoomBody);
  area.append(tabs, contents, dialog);
  for (const key of keys) {
    const tab = button(viewNames[key], 'quiet', () => {
      selected = key;
      active = -1;
      updateView(key);
      refresh();
    });
    tab.dataset.view = key;
    tabs.append(tab);
  }
  function refresh() {
    for (const tab of tabs.children) tab.setAttribute('aria-pressed', String(tab.dataset.view === selected));
    const review = report.strategy.screenshot_reviews[selected];
    const annotations = (report.strategy.reviewed_annotations ?? []).filter(item => item.image_id === selected && validRectangle(item)
      && (report.fixture ? ['manual_demo', 'verified'].includes(item.verification)
        : item.verification === 'verified' && item.image_hash === report.images[selected].sha256));
    const findings = review.findings ?? annotations.map((box, index) => ({ ...box, id: 'demo-' + index }));
    const boxIndex = finding => annotations.findIndex(box => box.finding_id === finding.id || (report.fixture && box.label === finding.label));
    const overlays = [];
    const entries = [];
    function choose(index) {
      active = index;
      for (const [i, overlay] of overlays) overlay.setAttribute('aria-pressed', String(i === index));
      entries.forEach((entry, i) => entry.classList.toggle('selected', i === index));
    }
    function stage(isZoom = false) {
      const image = add(el('div', 'image-stage' + (selected === 'mobile' ? ' portrait' : '')), screenshot(report, selected));
      annotations.forEach((box, i) => {
        const control = place(button('', 'hotspot', () => {
          choose(i);
          if (!isZoom) entries[i]?.scrollIntoView({ block: 'nearest' });
        }), box);
        control.dataset.number = String(i + 1);
        control.setAttribute('aria-label', 'Callout ' + (i + 1) + ' · ' + (box.label ?? findings.find(f => f.id === box.finding_id)?.label ?? 'Evidence'));
        control.hidden = !showBoxes;
        overlays.push([i, control]);
        image.append(control);
      });
      choose(active);
      return image;
    }
    const tools = buttons();
    if (annotations.length) {
      const toggle = button(showBoxes ? 'Hide boxes' : 'Show boxes', 'quiet', () => {
        showBoxes = !showBoxes;
        toggle.textContent = showBoxes ? 'Hide boxes' : 'Show boxes';
        overlays.forEach(([, control]) => control.hidden = !showBoxes);
      });
      tools.append(toggle);
    }
    tools.append(button('Enlarge capture', 'quiet', () => {
      overlays.splice(annotations.length);
      zoomBody.replaceChildren(stage(true));
      dialog.showModal();
    }));
    const screen = add(el('figure', 'evidence-screen'), add(el('div', 'screen-top'), el('strong', '', viewNames[selected] + ' capture'), tools),
      stage(), add(el('figcaption'), meta(review.url)));
    const writing = add(el('div', 'evidence-writing'), detail('What we observed', review.observation),
      detail('Why it matters', review.significance), detail('Recommended next step', review.action));
    for (const finding of findings) {
      const index = boxIndex(finding);
      const entry = add(el('article', 'finding'), index >= 0
        ? button(String(index + 1) + ' · ' + finding.label, 'finding-button', () => {
          showBoxes = true;
          overlays.forEach(([, control]) => control.hidden = false);
          const toggle = tools.querySelector('button');
          toggle.textContent = 'Hide boxes';
          choose(index);
          overlays.find(([i]) => i === index)?.[1].scrollIntoView({ block: 'nearest' });
        }) : h(finding.label), p(finding.observation), ...(finding.significance ? [p(finding.significance)] : []),
        p(finding.recommendation), ...(finding.rationale ? [meta(finding.rationale)] : []),
        ...(finding.validation ? [detail('How to validate', finding.validation)] : []),
        ...(finding.limitation ? [meta(finding.limitation)] : []));
      if (index >= 0) entries[index] = entry;
      writing.append(entry);
    }
    contents.replaceChildren(add(el('div', 'evidence-grid'), screen, writing));
    choose(active);
  }
  refresh();
  const print = el('div', 'print-captures');
  for (const key of keys) {
    const review = report.strategy.screenshot_reviews[key];
    const printStage = add(el('div', 'image-stage print-stage'), screenshot(report, key));
    const boxes = (report.strategy.reviewed_annotations ?? []).filter(item => item.image_id === key && validRectangle(item)
      && (report.fixture ? ['manual_demo', 'verified'].includes(item.verification)
        : item.verification === 'verified' && item.image_hash === report.images[key].sha256));
    boxes.forEach((box, index) => {
      const mark = place(el('span', 'hotspot'), box);
      mark.dataset.number = index + 1;
      mark.setAttribute('aria-hidden', 'true');
      printStage.append(mark);
    });
    const printFindings = (review.findings ?? boxes).map(item => {
      const index = boxes.findIndex(box => item.id ? box.finding_id === item.id : box.label === item.label);
      return add(el('div', 'detail'), h((index >= 0 ? (index + 1) + ' · ' : '') + item.label),
        p(item.observation), ...(item.significance ? [p(item.significance)] : []), p(item.recommendation),
        ...(item.validation ? [detail('How to validate', item.validation)] : []));
    });
    print.append(add(el('article', 'print-capture'), h(viewNames[key]), printStage, meta(review.url),
      detail('Observation', review.observation), detail('Significance', review.significance), detail('Action', review.action),
      ...printFindings));
  }
  return add(area, print);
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
  return result;
}

function technicalPreview(explore) {
  const specimen = el('div', 'technical-specimen');
  specimen.setAttribute('aria-hidden', 'true');
  for (const className of ['specimen-short', 'specimen-medium', 'specimen-long', 'specimen-medium', 'specimen-short']) {
    specimen.append(add(el('div', 'specimen-row'), el('span', className), el('span'), el('span')));
  }
  const sections = [
    ['Backlink quality & sources', 'Find which sites link to you, assess their relevance, and compare where competitors earn links.'],
    ['Technical SEO deep dive', 'Check which pages search engines can find, review metadata and internal links, and investigate loading bottlenecks.']
  ];
  const previewTitle = el('h2', '', 'Beyond the score.');
  previewTitle.tabIndex = -1;
  return add(el('section', 'technical-preview premium-surface'), specimen,
    add(el('div', 'technical-glass'), meta('Paid audit · Research preview'),
      previewTitle,
      add(el('div', 'technical-deliverables'), ...sections.map(([label, text]) => detail(label, text))),
      buttons(button('Explore the comprehensive audit', 'premium-button', explore)),
      meta('Research is commissioned with the comprehensive audit. Coverage depends on the site and available sources.')));
}

function technical(report, explore) {
  const { mobile, desktop, offpage } = report.measured_evidence;
  const row = (tag, ...values) => add(el('tr'), ...values.map(value => el(tag, '', format(value))));
  const seconds = value => value == null ? null : (value / 1000).toFixed(2) + ' s';
  const panel = (label, data) => add(el('section', 'technical-panel'), h(label),
    meta(data?.status ? 'PageSpeed · ' + data.status : 'Historical homepage lab snapshot'),
    ...(data?.url ? [meta(data.url + ' · ' + data.measured_at)] : []));
  const performance = add(el('section', 'technical-panel'), h('Lighthouse scores'),
    add(el('table'), add(el('thead'), row('th', 'Category', 'Mobile', 'Desktop')), add(el('tbody'),
      ...Object.entries({ performance: 'Performance', accessibility: 'Accessibility', best_practices: 'Best practices', seo: 'SEO' })
        .map(([key, label]) => row('td', label, percent(mobile?.[key]), percent(desktop?.[key]))))));
  for (const [label, data] of [['Mobile lab metrics', mobile], ['Desktop lab metrics', desktop]]) {
    performance.append(add(panel(label, data), add(el('dl', 'metric-list'), readout(seconds(data?.lcp_ms), 'LCP'),
      readout(seconds(data?.fcp_ms), 'FCP'), readout(data?.tbt_ms == null ? null : Math.round(data.tbt_ms) + ' ms', 'TBT'),
      readout(data?.cls, 'CLS'))));
  }
  const visibility = add(el('section', 'technical-panel'), h('Off-page visibility'), meta('Crawly independent index'),
    ...(offpage?.status ? [meta(offpage.status + ' · ' + offpage.measured_at)] : []),
    add(el('dl', 'metric-list'), readout(offpage?.total_links, 'Indexed backlinks'), readout(offpage?.referring_domains, 'Referring domains'),
      readout(offpage?.authority_score, 'Authority heuristic'), readout(offpage?.spam_score, 'Spam heuristic')));
  if (offpage?.coverage) visibility.append(p(offpage.coverage));
  if (offpage?.total_links === 0) visibility.append(p('This lookup returned zero indexed links. Crawly’s index covers a subset of the web.'));
  if (offpage?.domains?.length) visibility.append(h('Returned referring domains'),
    add(el('ul'), ...offpage.domains.slice(0, 5).map(domain => el('li', '', domain))));
  const preview = technicalPreview(explore);
  const header = heading('A healthier foundation.', 'Lab measurements and search diagnostics from the pages in scope.');
  header.append(button('Jump to the paid research preview', 'report-jump', () => preview.querySelector('h2').focus()));
  return add(el('div'), header,
    add(el('div', 'technical-grid'), performance, add(el('div', 'technical-sidebar'), preview, visibility)),
    add(el('aside', 'note'), p('Lighthouse measures lab conditions. Field performance and accessibility compliance require separate evidence. Mobile lab LCP above 4 seconds warrants investigation.')));
}

function comprehensiveAudit(report) {
  const keys = captureKeys(report);
  const capture = keys.find(key => key !== 'mobile') ?? keys[0];
  const video = add(el('div', 'premiere-video'),
    add(el('div', 'premiere-screen'), ...(capture ? [screenshot(report, capture)] : [])),
    add(el('div', 'premiere-caption'), el('h3', '', 'Personalised video walkthrough'),
      p('See the pages we would change and hear how we’d approach each improvement.')));
  video.querySelector('.premiere-screen').setAttribute('aria-hidden', 'true');
  const scope = add(el('details', 'premium-scope'), el('summary', 'premium-button', 'Explore the comprehensive audit'),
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
    scope, video);
}

function nextSteps(report) {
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
  const premium = comprehensiveAudit(report);
  const header = heading('Make the next move count.', 'Start with the changes and investigations supported by the evidence.');
  header.append(button('Jump to the comprehensive audit', 'report-jump', () => premium.querySelector('summary').focus()));
  return add(el('div'), header, add(el('div', 'roadmap-layout'), roadmapColumn, premium));
}

export function mountReport(root, report, { reviewUrl, preview = false } = {}) {
  document.title = report.client_name + ' | Website Experience Audit | Quack Studios';
  const scores = scoreReport(report);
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
    strategy(report), technical(report, openComprehensive), nextSteps(report)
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
  root.append(add(el('div', 'report-layout'), rail, main), footer, panel);
  function openComprehensive() {
    go(chapters.findIndex(([key]) => key === 'roadmap'));
    const scope = main.querySelector('#comprehensive-scope');
    scope.open = true;
    requestAnimationFrame(() => scope.querySelector('summary').focus());
  }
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
