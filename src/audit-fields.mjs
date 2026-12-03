import { add, button, el, meta, p } from './audit-dom.mjs';
import { criteria, gradeLabels, referringDomains, roadmap as resolvedRoadmap, viewNames } from './audit-model.mjs';

const short = (key, label) => [key, label, 1000];
const long = (key, label) => [key, label, 3500];
const options = values => values.map(value => [value, value]);
const priority = ['priority','Priority',options(['Now','Next','Later'])];
const effort = short('effort','Implementation effort');
const support = [long('rationale','Reasoning'),long('validation','How to validate'),long('limitation','Limitation')];
const id = () => 'a-' + crypto.randomUUID();
const group = label => add(el('fieldset','editor-fields'), el('legend','',label));
const panel = label => add(el('details','scope-details editorial-panel'), el('summary','',label));

function field(item, [key, label, spec], update) {
  const control = el(Array.isArray(spec) ? 'select' : spec >= 1000 ? 'textarea' : 'input');
  if (Array.isArray(spec)) {
    for (const [value, text] of spec) {
      const option = el('option','',text);
      option.value = value;
      control.append(option);
    }
  } else if (control.tagName === 'TEXTAREA') {
    control.rows = spec > 1000 ? 4 : 2;
    control.maxLength = spec;
  } else {
    control.maxLength = spec;
    if (label.includes('URL')) control.type = 'url';
  }
  control.value = item[key] ?? '';
  control.oninput = () => {
    if (control.value) item[key] = control.value;
    else delete item[key];
    update();
  };
  return add(el('label','form-label'),label,control);
}

function fields(label, item, specs, update) {
  return add(group(label),...specs.map(spec => field(item,spec,update)));
}

function list(label, items, create, editor, update, { duplicate = true, removed, restore } = {}) {
  const area = el('div','editor-collection');
  const rows = el('div');
  const createButton = button('Add ' + label,'quiet',() => {
    items.push(create());
    update();
    render(items.length-1);
  });
  area.append(rows,createButton);
  function render(active = -1, command = '') {
    rows.replaceChildren(...items.map((item,index) => {
      const actions = el('div','controls');
      const move = delta => {
        const next = index + delta;
        [items[index],items[next]] = [items[next],items[index]];
        update();
        render(next,delta < 0 ? 'Move up' : 'Move down');
      };
      const controls = [
        ['Move up',() => move(-1),index===0],
        ['Move down',() => move(1),index===items.length-1],
        ...(duplicate ? [['Duplicate',() => {
          const copy = structuredClone(item);
          if (Object.hasOwn(copy,'id')) copy.id = id();
          items.splice(index+1,0,copy);
          update();
          render(index+1);
        }]] : []),
        ['Delete',() => {
          const removal = removed?.(item);
          items.splice(index,1);
          update();
          render();
          const undo = button('Undo deletion','quiet',() => {
            items.splice(Math.min(index,items.length),0,item);
            restore?.(removal);
            update();
            undo.remove();
            render(Math.min(index,items.length-1));
          });
          area.append(undo);
          undo.focus();
        }]
      ];
      for (const [name,action,disabled] of controls) {
        const control = button(name,'quiet',action);
        control.disabled = Boolean(disabled);
        control.dataset.command = name;
        actions.append(control);
      }
      const entry = panel(item.label || item.title || item.element || (typeof item === 'string' && item) || label + ' ' + (index+1));
      entry.append(editor(item,index),actions);
      entry.open = active===index;
      return entry;
    }));
    if (active >= 0) {
      const target = rows.children[active];
      const control = [...target.querySelectorAll('button')].find(button => button.dataset.command===command && !button.disabled);
      (control ?? target.querySelector('input,textarea,select,summary')).focus();
    }
  }
  render();
  return area;
}

export function auditFields(report, sourceEvidence, update) {
  const provider = sourceEvidence.filter(source => source.kind !== 'manual');
  const manual = sourceEvidence.filter(source => source.kind === 'manual').map(({reviewer,recorded_at,...source}) => source);
  const catalogue = () => [...provider,...manual];
  const sources = () => [['','Select evidence'],...catalogue().map(source => [source.id,source.label + ' (' + source.id + ')'])];
  function evidence(item) {
    const content = group('Supporting evidence');
    const choices = el('div','editor-evidence-options');
    const sourceStatus = meta('');
    sourceStatus.setAttribute('role','status');
    function refresh() {
      choices.replaceChildren(...catalogue().map(source => {
        const control = el('input');
        control.type = 'checkbox';
        control.checked = item.evidence_ids.includes(source.id);
        control.onchange = () => {
          if (control.checked && item.evidence_ids.length >= 12) {
            control.checked = false;
            sourceStatus.textContent = 'Select up to 12 evidence sources.';
            return;
          }
          item.evidence_ids = control.checked ? [...item.evidence_ids,source.id] : item.evidence_ids.filter(value => value!==source.id);
          if (!control.checked && item.quotes) {
            item.quotes.splice(0,item.quotes.length,...item.quotes.filter(quote => quote.evidence_id!==source.id));
            renderQuotes();
          }
          sourceStatus.textContent = '';
          update();
        };
        return add(el('label','review-check'),control,el('span','',source.label + ' (' + source.id + ')'));
      }));
    }
    const references = add(panel('Choose evidence'),choices,sourceStatus);
    references.ontoggle = () => { if (references.open) refresh(); };
    content.append(references);
    const quoteArea = el('div');
    function renderQuotes() {
      if (!Object.hasOwn(item,'quotes')) return;
      quoteArea.replaceChildren(list('quotation',item.quotes,() => ({evidence_id:item.evidence_ids[0] ?? '',text:''}),quote => {
        const linked = sources().filter(([value]) => !value || item.evidence_ids.includes(value));
        const source = field(quote,['evidence_id','Quotation source',linked],update);
        const wording = field(quote,short('text','Exact wording'),update);
        const suggestions = el('select');
        const label = add(el('label','form-label'),'Use collected wording',suggestions);
        function refreshWording() {
          const evidence = catalogue().find(item => item.id === quote.evidence_id);
          const lines = evidence?.extracted_text ?? evidence?.visible_text ?? (evidence?.quotation ? [evidence.quotation] : []);
          suggestions.replaceChildren(el('option','','Select a captured excerpt'));
          suggestions.firstChild.value = '';
          for (const line of lines.filter(line=>line.length<=1000)) {
            const option = el('option','',line.length>140 ? line.slice(0,137) + '…' : line);
            option.value = line;
            suggestions.append(option);
          }
          label.hidden = suggestions.options.length === 1;
        }
        source.addEventListener('input',refreshWording);
        suggestions.onchange = () => {
          if (!suggestions.value) return;
          quote.text = wording.querySelector('textarea').value = suggestions.value;
          update();
        };
        refreshWording();
        return add(el('div'),source,label,wording);
      },update,{duplicate:false}));
    }
    if (Array.isArray(item.quotes)) {
      const quotes = panel('Exact quotations');
      quotes.ontoggle = () => { if (quotes.open) renderQuotes(); };
      quotes.append(quoteArea);
      content.append(quotes);
    }
    return content;
  }
  function findingEditor(item) {
    return add(el('div'),fields('Finding',item,[short('label','Title'),short('domain','Area'),
      ['target_type','Applies to',options(['element','region','whole_viewport'])],long('observation','Observation'),
      long('significance','Why it matters'),long('recommendation','Recommendation'),...support,priority,effort],update),evidence(item));
  }
  function createFinding(view) {
    return {id:id(), label:'New finding', domain:'Website experience', target_type:'region',
      evidence_ids:provider.filter(source=>source.image_id===view).slice(0,1).map(source=>source.id),quotes:[],priority:'Next'};
  }
  const writing = el('div','editor-sections');
  const strategy = report.strategy;
  const overview = panel('Executive summary and business context');
  overview.append(fields('Report details',report,[short('client_name','Business name')],update),
    fields('Executive assessment',strategy,[long('executive_summary','Executive summary'),long('overall_assessment','Overall assessment'),
      short('strength','Primary strengths'),short('opportunity','Primary opportunities')],update),
    fields('Business context',report.scope.context,[short('business','Business'),short('offer','Offer'),short('audience','Target audience'),
      short('stage','Decision stage'),short('goal','Audit objectives'),short('positioning','Positioning'),
      ['source','Context source',options(['supplied','working assumption'])]],update));
  const rubric = panel('V4 scores and justification');
  const categoryLabels = new Map();
  for (const category of criteria) {
    const categoryPanel = panel(category.name);
    categoryLabels.set(category.key,categoryPanel.firstChild);
    for (const [key,label] of category.checks) {
      const grade = strategy.rubric[category.key][key];
      grade.quotes ??= [];
      const selector = el('select');
      for (const [value,text] of [['','N/A · Insufficient evidence'],...gradeLabels.map((word,index) => [index,index + ' / 4 · ' + word])]) {
        const option = el('option','',text);
        option.value = value;
        selector.append(option);
      }
      selector.value = grade.score ?? '';
      selector.onchange = () => { grade.score = selector.value === '' ? null : Number(selector.value); update(); };
      categoryPanel.append(add(group(label),add(el('label','form-label'),'Score',selector),
        field(grade,short('evidence','Justification'),update),field(grade,long('observation','Additional observation'),update),evidence(grade)));
    }
    rubric.append(categoryPanel);
  }
  const captures = panel('Screenshot reviews and findings');
  function renderCaptures() {
    captures.replaceChildren(captures.firstChild);
    for (const [view,review] of Object.entries(strategy.screenshot_reviews)) {
      const section = panel(viewNames[view]);
      for (const item of review.findings) item.quotes ??= [];
      section.append(fields('Capture review',review,[long('observation','Observation'),long('significance','Why it matters'),
        long('action','Recommended action')],update),evidence(review),
      list('finding',review.findings,() => createFinding(view),findingEditor,update,{
        removed: finding => {
          const boxes = strategy.reviewed_annotations.filter(box => box.finding_id===finding.id);
          strategy.reviewed_annotations.splice(0,strategy.reviewed_annotations.length,...strategy.reviewed_annotations.filter(box => box.finding_id!==finding.id));
          return boxes;
        },
        restore: boxes => strategy.reviewed_annotations.push(...boxes)
      }));
      captures.append(section);
    }
  }
  renderCaptures();
  captures.ontoggle = () => { if (captures.open) renderCaptures(); };
  const commentary = panel('Consultant analysis and recommendations');
  strategy.commentary ??= {};
  commentary.append(fields('Section commentary',strategy.commentary,[
    long('branding','Branding'),long('messaging','Messaging'),long('conversion','Conversion and lead generation'),
    long('seo','SEO'),long('backlinks','Backlinks'),long('performance','Performance')
  ],update),
  list('consultant insight',report.consultant_insights,() => ({id:id(),priority:'Next',evidence_ids:[],quotes:[]}),item => {
    item.quotes ??= [];
    return add(el('div'),fields('Consultant insight',item,[short('title','Title'),short('domain','Area'),long('analysis','Analysis'),
      long('action','Recommended action'),...support,priority,effort],update),evidence(item));
  },update));
  const copy = panel('Customer journey and copy rewrites');
  copy.append(field(report.marketing,long('journey','Customer decision journey'),() => {
    report.marketing.journey ||= null;
    update();
  }),list('copy rewrite',report.marketing.rewrites,() => ({}),item => fields('Copy rewrite',item,[
    short('element','Page element'),long('existing','Existing exact copy'),long('suggested','Suggested copy'),
    long('reason','Reason'),['evidence_id','Source',sources()]
  ],update),update));
  copy.addEventListener('focusin',event => {
    const control = event.target;
    if (control.tagName !== 'SELECT') return;
    const selected = control.value;
    control.replaceChildren(...sources().map(([value,label]) => {
      const option = el('option','',label);
      option.value = value;
      return option;
    }));
    control.value = selected;
  });
  const roadmap = panel('Roadmap and limitations');
  const labAdvice = el('input');
  labAdvice.type = 'checkbox';
  labAdvice.checked = strategy.show_lcp_advice !== false;
  labAdvice.onchange = () => { strategy.show_lcp_advice = labAdvice.checked; update(); };
  const roadmapEntries = el('div');
  function renderRoadmap() {
    roadmapEntries.replaceChildren(list('roadmap action',strategy.roadmap,() => ({id:id(),priority:'Next',evidence_ids:[]}),item =>
      add(el('div'),fields('Roadmap action',item,[short('title','Title'),long('action','Action'),...support,priority,effort],update),
        evidence(item)),update));
  }
  const makeEditable = button('Copy measured LCP advice into the roadmap','quiet',() => {
    const item = resolvedRoadmap({...report,strategy:{...strategy,show_lcp_advice:true}}).find(action => action.id === 'mobile-lcp-investigation');
    if (!item) return;
    const evidence_ids = catalogue().filter(source => source.diagnostic==='mobile').slice(0,1).map(source=>source.id);
    strategy.roadmap.unshift({...item,id:id(),evidence_ids,rationale:'The measured mobile result warrants investigation.'});
    strategy.show_lcp_advice = labAdvice.checked = false;
    renderRoadmap();
    update();
    roadmapEntries.querySelector('summary').focus();
  });
  const adviceStatus = meta('');
  roadmap.ontoggle = () => {
    makeEditable.disabled = !(report.measured_evidence.mobile?.lcp_ms > 4000);
    adviceStatus.textContent = makeEditable.disabled ? 'Mobile LCP has no automatic investigation item at the current measurement.' : '';
  };
  roadmap.append(add(el('label','review-check'),labAdvice,el('span','','Include automatic investigation when mobile LCP exceeds 4 seconds')),
    makeEditable,adviceStatus,roadmapEntries,list('limitation',strategy.limitations,() => '',(item,index) => {
      const input = el('textarea');
      input.rows = 3;
      input.maxLength = 3500;
      input.value = item;
      input.oninput = () => { strategy.limitations[index] = input.value; update(); };
      return add(el('label','form-label'),'Report limitation',input);
    },update));
  renderRoadmap();
  const evidencePanel = panel('Source evidence and manual observations');
  const packet = add(panel('Inspect collected evidence'),...provider.map(source => add(panel(source.label),
    meta([source.kind,source.image_id ?? source.url,source.measured_at].filter(Boolean).join(' · ')),
    ...(source.visible_text ?? source.extracted_text ?? [source.detail]).filter(Boolean).map(p))));
  evidencePanel.append(packet,list('manual evidence',manual,() => ({id:id(),kind:'manual',evidence_type:'observation'}),source => {
    const original = sourceEvidence.find(item => item.id === source.id);
    const editor = fields('Reviewer evidence',source,[
      short('label','Evidence label'),['evidence_type','Evidence type',options(['observation','visual','copy','measurement'])],
      ['url','Source URL',1500],['secondary_url','Second page URL (for cross-page review)',1500],
      ['image_id','Associated capture',[['','None'],...Object.keys(report.images).map(key => [key,viewNames[key]])]],
      long('observation','Observation'),short('quotation','Exact quotation')
    ],update);
    if (original?.recorded_at) editor.append(meta('Recorded ' + new Date(original.recorded_at).toLocaleString('en-AU') + ' · Reviewer ' + original.reviewer));
    const upload = el('input');
    upload.type = 'file';
    upload.accept = 'image/png';
    const feedback = meta('');
    feedback.setAttribute('role','status');
    const image = el('img','manual-evidence-image');
    image.alt = 'Manually collected evidence';
    const refresh = () => {
      image.hidden = !source.screenshot;
      if (source.screenshot) image.src = 'data:image/png;base64,' + source.screenshot;
    };
    upload.onchange = async () => {
      const file = upload.files[0];
      if (!file) return;
      if (file.type !== 'image/png' || file.size > 500000) {
        feedback.textContent = 'Choose a PNG screenshot up to 500 KB.';
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        source.screenshot = String(reader.result).split(',')[1];
        feedback.textContent = 'Screenshot attached.';
        refresh();
        update();
      };
      reader.readAsDataURL(file);
    };
    refresh();
    editor.append(add(el('label','form-label'),'Optional screenshot (PNG, up to 500 KB)',upload),image,
      button('Remove screenshot','quiet',() => { delete source.screenshot; upload.value = ''; refresh(); update(); }),feedback);
    return editor;
  },update,{duplicate:false}));
  writing.append(overview,rubric,captures,commentary,copy,roadmap,evidencePanel);
  return {writing,manual,categoryLabels,findingEditor,createFinding,refreshFindings:renderCaptures };
}

export function measurementFields(report, update) {
  const corrections = [];
  const area = panel('Correct measured data');
  area.append(p('Use independently verified values and record the source and reason for every changed section. Lighthouse category scores use fractions from 0 to 1.'));
  for (const [section,data] of Object.entries(report.measured_evidence)) {
    if (!data) continue;
    const region = panel(section === 'offpage' ? 'Backlink index' : viewNames[section] + ' Lighthouse');
    const reason = {section};
    corrections.push(reason);
    const dataStatus = ['status','Result availability',options(['available','unavailable','blocked','failed'])];
    region.append(meta(data.url + ' · Originally captured ' + data.measured_at),field(data,dataStatus,update));
    const fieldsBySection = section === 'offpage' ? [
      ['http_status','Provider HTTP status'],['total_links','Total backlinks'],['referring_domains','Referring domains'],
      ['authority_score','Domain authority score / 100'],['spam_score','Spam score / 100']
    ] : [
      ['performance','Performance (0–1)'],['accessibility','Accessibility (0–1)'],['best_practices','Best practices (0–1)'],
      ['seo','SEO (0–1)'],['lcp_ms','LCP (milliseconds)'],['fcp_ms','FCP (milliseconds)'],['tbt_ms','TBT (milliseconds)'],
      ['cls','Cumulative layout shift'],['speed_index_ms','Speed Index (milliseconds)'],['tti_ms','Time to interactive (milliseconds)']
    ];
    const numeric = add(el('div','numeric-fields'),...fieldsBySection.map(([key,label]) => numberField(data,key,label,update)));
    region.append(numeric);
    if (section === 'offpage') {
      const rows = referringDomains(data);
      region.append(field(data,short('coverage','Provider coverage'),update),field(data,['spam_risk','Provider spam risk label',80],update),list('referring record',rows,() => ({}),item => add(el('div'),
        fields('Referring source',item,[['source_domain','Source domain',253],['source_url','Source page URL',1500],
          ['quality_rating','Provider quality rating',80]],update),
        ...[['link_count','Link count'],['domain_rating','Domain rating / 100'],['pagerank_rank','PageRank rank'],['harmonic_rank','Harmonic rank']]
          .map(([key,label]) => numberField(item,key,label,update))),() => {
          data.backlink_records = rows;
          data.domains = [];
          update();
        }));
      // Text and number edits inside a row also need to promote historical domain strings.
      region.addEventListener('input',event => {
        if (!event.target.closest('.editor-collection')) return;
        data.backlink_records = rows;
        data.domains = [];
        update();
      });
    }
    region.append(fields('Correction provenance',reason,[short('reason','Why this is being corrected'),['source_url','Verification source URL',1500]],update));
    area.append(region);
  }
  return {area,corrections};
}

function numberField(item,key,label,update) {
  const input = el('input');
  input.type = 'number';
  input.min = 0;
  input.step = 'any';
  input.value = item[key] ?? '';
  input.oninput = () => { item[key] = Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : null; update(); };
  return add(el('label','form-label'),label,input);
}
