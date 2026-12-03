import { add, button, el, meta, p } from './audit-dom.mjs';
import { band, criteria, criterionEvidenceIssue, evidenceText, gradeLabels, gradeTone, scoreLabel, referringDomains, roadmap as resolvedRoadmap, viewNames } from './audit-model.mjs';

const short = (key, label) => [key, label, 1000];
const long = (key, label) => [key, label, 3500];
const options = values => values.map(value => [value, value]);
const priority = ['priority','Priority',options(['Now','Next','Later'])];
const effort = short('effort','Implementation effort');
const support = [long('rationale','Reasoning'),long('validation','How to validate'),long('limitation','Limitation')];
const id = () => 'a-' + crypto.randomUUID();
const group = label => add(el('fieldset','editor-fields'), el('legend','',label));
const panel = label => add(el('details','scope-details editorial-panel'), el('summary','',label));

function field(item, [key, label, spec, rows], update) {
  const control = el(Array.isArray(spec) ? 'select' : spec >= 1000 ? 'textarea' : 'input');
  if (Array.isArray(spec)) {
    for (const [value, text] of spec) {
      const option = el('option','',text);
      option.value = value;
      control.append(option);
    }
  } else if (control.tagName === 'TEXTAREA') {
    control.rows = rows ?? (spec > 1000 ? 4 : 2);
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
  area.append(createButton,rows);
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
  const sources = () => [['','Select evidence'],...catalogue().map(source => [source.id,source.label])];
  function evidence(item, extras = [], caption = 'Evidence and quotations') {
    const summary = el('summary');
    const content = add(el('details','rubric-support editor-source'), summary);
    const title = () => {
      const count=item.evidence_ids.length;
      summary.textContent=caption+' · '+count+(count===1?' source':' sources');
    };
    const choices = el('div','editor-evidence-options');
    const quoteArea = el('div','editor-quotes');
    const sourceStatus = meta('');
    sourceStatus.setAttribute('role','status');
    const search = el('input');
    search.type = 'search';
    search.placeholder = 'Search evidence';
    search.setAttribute('aria-label','Search evidence');
    const sourceType = source => source.kind==='V' ? viewNames[source.image_id]+' capture' : source.kind==='T' ? 'Website copy' :
      source.kind==='M' ? source.provider : 'Manual '+source.evidence_type;
    function refreshChoices() {
      const query = search.value.trim().toLowerCase();
      const matches = catalogue().filter(source => (source.label+' '+sourceType(source)).toLowerCase().includes(query));
      choices.replaceChildren(...matches.map(source => {
        const control = el('input');
        control.type = 'checkbox';
        control.checked = item.evidence_ids.includes(source.id);
        control.onchange = () => {
          if (control.checked && item.evidence_ids.length >= 12) {
            control.checked = false;
            sourceStatus.textContent = 'Select up to 12 evidence sources.';
            return;
          }
          item.evidence_ids = control.checked ? [...item.evidence_ids,source.id] : item.evidence_ids.filter(value=>value!==source.id);
          if (!control.checked && item.quotes) item.quotes = item.quotes.filter(quote=>quote.evidence_id!==source.id);
          sourceStatus.textContent = '';
          title();
          refreshQuotes();
          update();
        };
        return add(el('label','review-check'),control,el('span','',source.label),meta(sourceType(source)));
      }));
      for (const id of item.evidence_ids.filter(id=>!catalogue().some(source=>source.id===id))) {
        choices.append(button('Remove unavailable source','quiet',() => {
          item.evidence_ids=item.evidence_ids.filter(value=>value!==id);
          if (item.quotes) item.quotes=item.quotes.filter(quote=>quote.evidence_id!==id);
          title();
          refreshChoices();
          refreshQuotes();
          update();
        }));
      }
      if (!choices.childElementCount) choices.append(meta('No matching sources.'));
    }
    function refreshQuotes(focus = false) {
      if (!Array.isArray(item.quotes)) return;
      const available = sources().filter(([value]) => !value || item.evidence_ids.includes(value));
      quoteArea.replaceChildren(...item.quotes.map((quote,index) => {
        const source = field(quote,['evidence_id','Quotation source',available],update);
        const wording = field(quote,short('text','Exact wording'),update);
        const suggestions = el('select');
        const collected = add(el('label','form-label'),'Use collected wording',suggestions);
        function refreshWording() {
          const packet = catalogue().find(source=>source.id===quote.evidence_id);
          suggestions.replaceChildren(el('option','','Select an excerpt'));
          suggestions.firstChild.value = '';
          for (const line of evidenceText(packet).filter(line=>line.length<=1000)) {
            const option = el('option','',line.length>140 ? line.slice(0,137)+'…' : line);
            option.value = line;
            suggestions.append(option);
          }
          collected.hidden = suggestions.options.length === 1;
        }
        source.addEventListener('input',refreshWording);
        suggestions.onchange = () => {
          if (!suggestions.value) return;
          quote.text = wording.querySelector('textarea').value = suggestions.value;
          update();
        };
        refreshWording();
        return add(el('div','editor-quote'),source,collected,wording,
          button('Remove quotation','quiet',() => { item.quotes.splice(index,1); refreshQuotes(); update(); }));
      }));
      const addQuote = button('Add quotation','quiet',() => {
        item.quotes.push({evidence_id:item.evidence_ids[0],text:''});
        refreshQuotes(true);
        update();
      });
      addQuote.disabled = !item.evidence_ids.length || item.quotes.length>=8;
      quoteArea.append(addQuote);
      if (focus) quoteArea.lastElementChild.previousElementSibling?.querySelector('textarea').focus();
    }
    const newEvidence = el('div','editor-inline-evidence');
    const addSource = button('Add manual evidence','quiet',() => {
      const source = { id:id(), kind:'manual', evidence_type:'observation' };
      addSource.hidden = true;
      const issue = meta('');
      issue.setAttribute('role','status');
      const editor = manualEditor(source,()=>{});
      const close = () => { newEvidence.replaceChildren(); addSource.hidden = false; };
      newEvidence.append(editor,add(el('div','controls'),button('Attach evidence','primary',() => {
        if (!source.label?.trim() || !source.observation?.trim()) {
          issue.textContent = 'Enter a label and an observation.';
          return;
        }
        if ((source.quotation && !source.url) || [source.url,source.secondary_url].some(value=>value && !/^https?:\/\//i.test(value))) {
          issue.textContent = 'Use a complete HTTP or HTTPS source URL. An exact quotation requires a URL.';
          return;
        }
        if (item.evidence_ids.length>=12 || manual.length>=100) {
          issue.textContent = 'The evidence limit has been reached.';
          return;
        }
        manual.push(source);
        item.evidence_ids.push(source.id);
        refreshManualList();
        search.value='';
        refreshChoices();
        refreshQuotes();
        title();
        close();
        addSource.focus();
        update();
      }),button('Cancel','quiet',() => { close(); addSource.focus(); })),issue);
      editor.querySelector('textarea').focus();
    });
    search.oninput = refreshChoices;
    content.ontoggle = () => {
      if (content.open) { refreshChoices(); refreshQuotes(); }
    };
    content.append(add(el('div','editor-evidence-content'),...extras,search,choices,sourceStatus,addSource,newEvidence,quoteArea));
    title();
    return content;
  }

  function findingEditor(item, onChange) {
    item.quotes ??= [];
    const changed = () => { update(); onChange(); };
    return add(el('div','finding-fields'),
      field(item,['label','Finding title',1000,1],changed),
      field(item,long('observation','Observation'),changed),
      field(item,long('recommendation','Recommended next step'),changed),
      field(item,long('significance','Significance'),changed),
      add(evidence(item,[field(item,short('domain','Area'),changed),
        field(item,['target_type','Applies to',[
          ['element','Specific element'],['region','Screenshot region'],['whole_viewport','Whole viewport']
        ]],changed),...([...support,priority,effort].map(spec=>field(item,spec,changed)))],'Finding details and evidence')));
  }
  function createFinding(view) {
    return {id:id(), label:'New finding', domain:'Website experience', target_type:'region',
      evidence_ids:provider.filter(source=>source.kind==='V' && source.image_id===view).slice(0,1).map(source=>source.id),quotes:[],priority:'Next'};
  }
  const captureEditor = review => add(panel('Capture summary'),fields('Overview for this capture',review,[
    long('observation','Observation'),long('significance','Why it matters'),long('action','Recommended action')
  ],update),evidence(review));
  const strategy = report.strategy;
  const introduction = add(el('div'),fields('Report details',report,[short('client_name','Business name')],update),
    fields('Business context',report.scope.context,[short('business','Business'),short('offer','Offer'),short('audience','Target audience'),
      short('stage','Decision stage'),short('goal','Audit objectives'),short('positioning','Positioning'),
      ['source','Context source',options(['supplied','working assumption'])]],update));
  const executive = add(el('div'),fields('Executive assessment',strategy,[long('executive_summary','Executive summary'),long('overall_assessment','Overall assessment'),
    short('strength','Primary strengths'),short('opportunity','Primary opportunities')],update));
  const rubric = el('div','rubric-editor');
  const rubricNav = el('nav','rubric-index');
  rubricNav.setAttribute('aria-label','Scoring categories');
  rubric.append(rubricNav);
  const categoryPanels = new Map();
  function selectCategory(key, focus = false) {
    for (const [id,category] of categoryPanels) {
      category.panel.hidden = id!==key;
      category.nav.setAttribute('aria-pressed',String(id===key));
    }
    if (focus) categoryPanels.get(key).heading.focus({preventScroll:true});
  }
  for (const category of criteria) {
    const heading = el('h3','',category.name);
    heading.tabIndex = -1;
    const navScore = el('strong','score-value');
    const navMeta = meta('');
    const nav = button(category.name,'rubric-index-link',()=>selectCategory(category.key));
    nav.append(navScore,navMeta);
    rubricNav.append(nav);
    const score = el('strong','score-value');
    const coverage = meta('');
    const panel = add(el('section','rubric-section'),add(el('header','rubric-section-head'),heading,
      add(el('div','rubric-category-score'),score,coverage)));
    const checks = category.checks.map(([key,label]) => {
      const grade = strategy.rubric[category.key][key];
      grade.quotes ??= [];
      const name = el('h4','',label);
      const segment = el('div','grade-selector');
      segment.setAttribute('role','group');
      segment.setAttribute('aria-label','Score for '+label);
      const current = meta('');
      current.setAttribute('aria-live','polite');
      const controls = [null,0,1,2,3,4].map(value=>{
        const control=button(value===null?'N/A':String(value),'grade-option '+gradeTone(value),() => {
          grade.score=value;
          update();
        });
        const description=value===null?'Insufficient evidence':gradeLabels[value];
        control.title=description;
        control.setAttribute('aria-label',(value===null?'N/A':String(value))+' · '+description);
        segment.append(control);
        return [value,control];
      });
      const reason = field(grade,['evidence','Justification',1000,3],update);
      const source = evidence(grade,[field(grade,long('observation','Additional observation'),update)]);
      const problem = el('p','criterion-issue');
      problem.id = 'assessment-issue-'+category.key+'-'+key;
      problem.setAttribute('role','status');
      const go = button('Choose or add evidence','text-control',() => {
        source.open = true;
        source.querySelector('summary').focus();
      });
      const warning = add(el('div','criterion-warning'),problem,go);
      reason.querySelector('textarea').setAttribute('aria-describedby',problem.id);
      segment.setAttribute('aria-describedby',problem.id);
      panel.append(add(el('article','editor-criterion'),add(el('header','editor-criterion-head'),name,
        add(el('div','editor-grade'),segment,current)),reason,warning,source));
      return {key,grade,controls,current,reason,source,problem,warning,go};
    });
    rubric.append(panel);
    categoryPanels.set(category.key,{panel,heading,nav,navScore,navMeta,score,coverage,checks});
  }
  selectCategory(criteria[0].key);
  function syncScores(scores) {
    let firstIssue;
    const packet = new Map(catalogue().map(source=>[source.id,source]));
    for (const category of scores.categories.filter(item=>item.checks)) {
      const entry = categoryPanels.get(category.key);
      const [status,tone] = band(category.score);
      for (const score of [entry.score,entry.navScore]) {
        score.textContent = scoreLabel(category.score);
        score.className = 'score-value '+tone;
      }
      entry.navMeta.textContent = category.weight+'% weight · '+category.count+'/4 assessed';
      entry.coverage.textContent = status+' · '+entry.navMeta.textContent;
      for (const check of entry.checks) {
        const {grade,controls,current,reason,source,problem,warning,go,key} = check;
        const value = grade.score ?? null;
        controls.forEach(([option,control])=>control.setAttribute('aria-pressed',String(option===value)));
        current.textContent = value===null?'Unassessed':scoreLabel(value,4)+' · '+gradeLabels[value];
        current.className = 'meta '+gradeTone(value);
        const linked = grade.evidence_ids.map(id=>packet.get(id)).filter(Boolean);
        const invalidQuote = grade.quotes.some(quote=>!grade.evidence_ids.includes(quote.evidence_id) ||
          !quote.text?.trim() || !evidenceText(packet.get(quote.evidence_id)).some(line=>line.includes(quote.text.trim())));
        const badReason = !grade.evidence?.trim();
        const issue = badReason?'Enter a written justification for this criterion.':
          linked.length!==grade.evidence_ids.length?'Replace or remove an evidence source that is no longer attached.':
          invalidQuote?'Enter exact wording from a linked source or remove the incomplete quotation.':
          criterionEvidenceIssue(category.key,key,grade,linked,report.images);
        if (problem.textContent!==issue) problem.textContent=issue;
        warning.hidden = !issue;
        go.hidden = badReason;
        reason.querySelector('textarea').setAttribute('aria-invalid',String(badReason));
        if (issue && !firstIssue) firstIssue = () => {
          selectCategory(category.key);
          if (badReason) reason.querySelector('textarea').focus();
          else { source.open = true; source.querySelector('summary').focus(); }
        };
      }
    }
    return firstIssue;
  }
  const commentary = el('div');
  strategy.commentary ??= {};
  commentary.append(fields('Section commentary',strategy.commentary,[
    long('branding','Branding'),long('messaging','Messaging'),long('conversion','Conversion and lead generation')
  ],update),
  list('consultant insight',report.consultant_insights,() => ({id:id(),priority:'Next',evidence_ids:[],quotes:[]}),item => {
    item.quotes ??= [];
    return add(el('div'),fields('Consultant insight',item,[short('title','Title'),short('domain','Area'),long('analysis','Analysis'),
      long('action','Recommended action'),...support,priority,effort],update),evidence(item));
  },update));
  const copy = add(el('section','editor-topic'),el('h3','','Customer journey and copy rewrites'));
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
  const roadmap = el('div');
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
  function refreshRoadmapAdvice() {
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
  const manualList = el('div');
  evidencePanel.append(packet,manualList);
  function refreshManualList() {
    manualList.replaceChildren(list('manual evidence',manual,() => ({id:id(),kind:'manual',evidence_type:'observation'}),manualEditor,update,{duplicate:false}));
  }
  function manualEditor(source, edited = update) {
    if (typeof edited!=='function') edited=update;
    const original = sourceEvidence.find(item => item.id === source.id);
    const editor = fields('Reviewer evidence',source,[
      short('label','Evidence label'),['evidence_type','Evidence type',options(['observation','visual','copy','measurement'])],
      ['url','Source URL',1500],['secondary_url','Second page URL (for cross-page review)',1500],
      ['image_id','Associated capture',[['','None'],...Object.keys(report.images).map(key => [key,viewNames[key]])]],
      long('observation','Observation'),short('quotation','Exact quotation')
    ],edited);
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
        edited();
      };
      reader.readAsDataURL(file);
    };
    refresh();
    editor.append(add(el('label','form-label'),'Optional screenshot (PNG, up to 500 KB)',upload),image,
      button('Remove screenshot','quiet',() => { delete source.screenshot; upload.value = ''; refresh(); edited(); }),feedback);
    return editor;
  }
  refreshManualList();
  const technical = fields('Technical commentary',strategy.commentary,[long('seo','SEO'),long('backlinks','Backlinks'),
    long('performance','Performance')],update);
  return {introduction,executive,rubric,commentary:add(el('div'),commentary,copy),roadmap,technical,
    evidencePanel,manual,findingEditor,createFinding,captureEditor,syncScores,refreshRoadmapAdvice};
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
      const records = el('div');
      function renderRecords() {
      records.replaceChildren(list('referring record',rows,() => ({}),item => add(el('div'),
        fields('Referring source',item,[['source_domain','Source domain',253],['source_url','Source page URL',1500],
          ['quality_rating','Provider quality rating',80]],update),
        flagField(item,'is_suspicious','Suspicious flag',update),flagField(item,'is_toxic','Toxic flag',update),
        ...[['link_count','Link count'],['domain_rating','Domain rating / 100'],['pagerank_rank','PageRank rank'],['harmonic_rank','Harmonic rank']]
          .map(([key,label]) => numberField(item,key,label,update))),() => {
          data.backlink_records = rows;
          data.domains = [];
          update();
        }));
      }
      renderRecords();
      region.append(field(data,short('coverage','Provider coverage'),update),field(data,['spam_risk','Provider spam risk label',80],update),
        backlinkImport(data.url,imported=>{
          rows.splice(0,rows.length,...imported);
          data.backlink_records=rows;
          data.domains=[];
          renderRecords();
          update();
        }),records);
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

function flagField(item,key,label,update) {
  const proxy={value:item[key]===undefined?'':String(item[key])};
  return field(proxy,['value',label,[['','Unknown'],['true','Yes'],['false','No']]],()=>{
    if (proxy.value) item[key]=proxy.value==='true';
    else delete item[key];
    update();
  });
}

function backlinkImport(website,apply) {
  const area=panel('Import historical referring domains');
  const picker=el('input');
  picker.type='file';
  picker.accept='.json,application/json';
  const status=el('p','meta');
  status.setAttribute('role','status');
  let rows;
  const commit=button('Use these referring domains','quiet',()=>{
    if (!rows) return;
    apply(rows);
    status.textContent=rows.length+' referring-domain records are ready to save. Enter the correction reason and verification source.';
    rows=undefined;
    picker.value='';
    commit.disabled=true;
  });
  commit.disabled=true;
  picker.onchange=async()=>{
    rows=undefined;
    commit.disabled=true;
    const file=picker.files[0];
    if (!file) return;
    if (file.size>500000) { status.textContent='Choose a Crawly JSON export smaller than 500 KB.'; return; }
    try {
      const data=JSON.parse(await file.text());
      const payload=data.data ?? data;
      const importedSite=payload.domain ?? payload.report?.website_url;
      if (importedSite && website) {
        const host=value=>new URL(value.includes('://')?value:'https://'+value).hostname.replace(/^www\./,'');
        if (host(importedSite)!==host(website)) throw new Error('This Crawly export belongs to a different website.');
      }
      const rowsIn=Array.isArray(payload)?payload:payload.report?.measured_evidence?.offpage?.backlink_records ??
        payload.backlink_records ?? payload.backlinks?.rows ?? payload.backlinks?.backlinks;
      if (!Array.isArray(rowsIn) || !rowsIn.length || rowsIn.length>100) throw new Error('Use a file with 1 to 100 verified referring records.');
      rows=rowsIn.map(row=>{
        const domain=row.source_domain?.trim().toLowerCase();
        if (!domain || domain.length>253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(domain)) {
          throw new Error('Every record needs a valid source domain.');
        }
        const result={source_domain:domain};
        for (const key of ['link_count','harmonic_rank','pagerank_rank']) {
          if (row[key]==null) continue;
          if (!Number.isSafeInteger(row[key]) || row[key]<0) throw new Error('Link counts and ranks must be non-negative integers.');
          result[key]=row[key];
        }
        for (const key of ['is_suspicious','is_toxic']) {
          if (typeof row[key]==='boolean') result[key]=row[key];
          else if (row[key]!=null) throw new Error('Suspicious and toxic flags must be true or false.');
        }
        const quality=row.quality_rating ?? (typeof row.domain_rating==='string'?row.domain_rating:undefined);
        if (quality!==undefined) {
          if (typeof quality!=='string' || !quality.trim() || quality.length>80) throw new Error('Check the imported quality ratings.');
          result.quality_rating=quality;
        }
        if (typeof row.domain_rating==='number') {
          if (!Number.isFinite(row.domain_rating) || row.domain_rating<0 || row.domain_rating>100) throw new Error('Numeric ratings must use the 0–100 scale.');
          result.domain_rating=row.domain_rating;
        }
        if (row.source_url!=null) {
          let url;
          try { url=new URL(row.source_url); } catch { throw new Error('Check the imported source page URLs.'); }
          if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.hash ||
            url.hostname.replace(/^www\./,'')!==domain.replace(/^www\./,'') || url.href.length>1500) throw new Error('Check the imported source page URLs.');
          result.source_url=url.href;
        }
        return result;
      });
      if (new Set(rows.map(row=>row.source_url??row.source_domain)).size!==rows.length) throw new Error('Remove duplicate records before importing.');
      const first=referringDomains({backlink_records:rows}).slice(0,3).map(row=>row.source_domain);
      status.textContent=rows.length+' records ready. Highest-ranked sources: '+first.join(', ')+'. Applying replaces the referring records in this draft.';
      commit.disabled=false;
    } catch(error) {
      rows=undefined;
      status.textContent=error instanceof SyntaxError?'Choose a valid Crawly JSON export.':error.message;
    }
  };
  area.append(p('Use verified Crawly records from this website. The import keeps the current aggregate measurements and uses the same reason and source fields as a manual correction.'),
    add(el('label','form-label'),'Crawly JSON export',picker),status,commit);
  return area;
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
