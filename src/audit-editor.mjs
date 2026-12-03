import { captureKeys, imageSource, validRectangle, viewNames } from './audit-model.mjs';
import { add, button, el, h, meta, p, place } from './audit-dom.mjs';

const corners = { nw:['x0','y0'], ne:['x1','y0'], se:['x1','y1'], sw:['x0','y1'] };
const edges = { x0:'Left', y0:'Top', x1:'Right', y1:'Bottom' };
const clamp = (value, low=0, high=1000) => Math.min(high,Math.max(low,value));
const newId = prefix => prefix+'-'+crypto.randomUUID();

function move(box, dx, dy) {
  dx=clamp(dx,-box.x0,1000-box.x1);
  dy=clamp(dy,-box.y0,1000-box.y1);
  return {x0:box.x0+dx,x1:box.x1+dx,y0:box.y0+dy,y1:box.y1+dy};
}

export function mountEditor(root, report, update, announce, editors) {
  const keys=captureKeys(report);
  if (!keys.length) {
    root.append(p('This audit has no screenshot captures. The written and measured evidence is available in the other sections.'));
    return;
  }
  let key=keys[0];
  let tool='select';
  let gesture;
  const stored=report.strategy.reviewed_annotations ??= [];
  for (const box of stored) box.id ??= newId('box');
  const state=new Map(keys.map(view=>[view,{finding:null,box:null,zoom:0,scroll:[0,0]}]));
  const images=new Map();
  const undo=[];
  const redo=[];
  const tabBar=el('nav','tabs annotation-tabs');
  const canvas=el('div','annotation-canvas');
  const findingsList=el('div','annotation-findings');
  const detail=el('div','annotation-detail');
  const review=el('div','annotation-summary');
  const tools=el('div','annotation-tools');
  const viewport=el('div','editor-viewport');
  const labels=new Map();
  tabBar.setAttribute('aria-label','Screenshots');
  viewport.tabIndex=0;
  viewport.setAttribute('aria-label','Scrollable screenshot canvas');
  canvas.append(tools,viewport);
  root.append(tabBar,add(el('div','annotation-layout'),canvas,add(el('aside','annotation-side'),findingsList,detail)),review);

  const current=()=>state.get(key);
  const findings=()=>report.strategy.screenshot_reviews[key].findings;
  const boxes=()=>stored.filter(box=>box.image_id===key);
  const selectedFinding=()=>findings().find(finding=>finding.id===current().finding);
  const selectedBox=()=>stored.find(box=>box.id===current().box);
  const labelOf=finding=>finding?.label?.trim() || 'Untitled finding';

  for (const view of keys) {
    const tab=button(viewNames[view],'quiet',()=>{
      current().scroll=[viewport.scrollLeft,viewport.scrollTop];
      key=view;
      tool='select';
      render();
    });
    tab.dataset.view=view;
    tabBar.append(tab);
  }

  function assign(id,value) {
    const index=stored.findIndex(box=>box.id===id);
    if (index>=0 && value) stored[index]=value;
    else if (index>=0) stored.splice(index,1);
    else if (value) stored.push(value);
  }

  function apply(next, create=false) {
    const before=create ? null : selectedBox();
    if (next && !before && stored.length>=240) {
      announce('This report already has 240 annotations.',true);
      return;
    }
    const id=before?.id ?? newId('box');
    const after=next && {...before,...next,id,image_id:key,finding_id:next.finding_id ?? current().finding,
      image_hash:report.images[key].sha256,verification:'verified'};
    undo.push({before,after,id,key});
    redo.length=0;
    assign(id,after);
    current().box=after?.id ?? null;
    if (after) current().finding=after.finding_id;
    update();
  }

  function replay(from,to,side) {
    const change=from.at(-1);
    if (!change) return;
    const value=change[side];
    const requested=report.strategy.screenshot_reviews[change.key].findings.find(item=>item.id===value?.finding_id);
    if (value && (!requested || requested.target_type==='whole_viewport')) {
      announce('Restore the original finding and its region scope before restoring this rectangle.',true);
      return;
    }
    from.pop();
    to.push(change);
    current().scroll=[viewport.scrollLeft,viewport.scrollTop];
    key=change.key;
    assign(change.id,value);
    current().box=value?.id ?? null;
    current().finding=value?.finding_id ?? (change.before ?? change.after).finding_id;
    update();
    render(side==='before'?'undo':'redo');
    announce(side==='before'?'Annotation edit undone.':'Annotation edit restored.');
  }

  function chooseFinding(finding,focus=false) {
    current().finding=finding.id;
    current().box=null;
    render(focus?'finding-title':null);
    if (focus && root.clientWidth<700) detail.querySelector('[data-command=finding-title]').scrollIntoView({block:'nearest'});
  }

  function chooseBox(box,focus=false) {
    current().box=box.id;
    current().finding=box.finding_id;
    render(focus?'box':null);
  }

  function refreshLabels() {
    for (const finding of findings()) {
      const entry=labels.get(finding.id);
      if (entry) entry.textContent=labelOf(finding);
    }
    const select=detail.querySelector('[data-command=reassign]');
    if (select) for (const option of select.options) option.textContent=labelOf(findings().find(item=>item.id===option.value));
    for (const region of viewport.querySelectorAll('[data-rectangle]')) {
      const box=stored.find(item=>item.id===region.dataset.rectangle);
      const finding=findings().find(item=>item.id===box?.finding_id);
      region.title=box?.label || labelOf(finding);
      region.setAttribute('aria-label','Rectangle '+region.dataset.number+' · '+region.title);
    }
  }

  function render(refocus) {
    const draft=current();
    const capture=report.images[key];
    const screenshotReview=report.strategy.screenshot_reviews[key];
    gesture=undefined;
    if (!selectedFinding()) draft.finding=findings()[0]?.id ?? null;
    const item=selectedFinding();
    const canDraw=!!item && item.target_type!=='whole_viewport';
    if (!canDraw && tool==='draw') tool='select';
    for (const tab of tabBar.children) tab.setAttribute('aria-pressed',String(tab.dataset.view===key));
    const previous=viewport.firstElementChild;
    const lastScroll=previous?.dataset.view===key ? [viewport.scrollLeft,viewport.scrollTop] : draft.scroll;
    if (!images.has(key)) images.set(key,el('img'));
    const image=images.get(key);
    const source=imageSource(report,key);
    if (image.getAttribute('src')!==source) image.src=source;
    image.alt=viewNames[key]+' original capture';
    image.width=capture.width;
    image.height=capture.height;
    const stage=add(el('div','image-stage editor-stage'),image);
    stage.dataset.view=key;
    stage.dataset.tool=tool;
    if (draft.zoom) stage.style.width=draft.zoom+'px';
    else if (key==='mobile') stage.style.width='min(100%, 400px)';
    const overlay=el('div','editor-overlay');
    stage.append(overlay);
    viewport.replaceChildren(stage);
    [viewport.scrollLeft,viewport.scrollTop]=lastScroll;

    function action(name,label,handler,disabled=false) {
      const control=button(label,'quiet',handler);
      control.dataset.command=name;
      control.disabled=disabled;
      return control;
    }
    const modes=el('div','annotation-tool-group');
    modes.setAttribute('role','group');
    modes.setAttribute('aria-label','Canvas tool');
    for (const [mode,label] of [['select','Select / move'],['draw','Draw rectangle'],['pan','Pan']]) {
      const control=action(mode,label,()=>{ tool=mode; render(mode); },mode==='draw' && !canDraw);
      control.setAttribute('aria-pressed',String(tool===mode));
      modes.append(control);
    }
    const zoom=(factor,name)=>{
      draft.zoom=factor===1?capture.width:clamp(Math.round(stage.getBoundingClientRect().width*factor),160,Math.max(2400,capture.width*2));
      render(name);
    };
    const viewControls=add(el('div','annotation-tool-group'),
      action('fit','Fit',()=>{ draft.zoom=0; render('fit'); }),
      action('out','Zoom out',()=>zoom(.8,'out')),action('in','Zoom in',()=>zoom(1.25,'in')),
      action('actual','Actual size',()=>zoom(1,'actual')));
    const changes=add(el('div','annotation-tool-group'),action('undo','Undo',()=>replay(undo,redo,'before'),!undo.length),
      action('redo','Redo',()=>replay(redo,undo,'after'),!redo.length));
    tools.replaceChildren(modes,viewControls,changes);

    const list=el('ol','findings-list');
    labels.clear();
    for (const [index,finding] of findings().entries()) {
      const name=el('span','finding-list-name',labelOf(finding));
      labels.set(finding.id,name);
      const count=boxes().filter(box=>box.finding_id===finding.id).length;
      const choice=button('','finding-choice',()=>chooseFinding(finding,true));
      choice.setAttribute('aria-pressed',String(finding.id===draft.finding));
      choice.append(el('span','finding-number',index+1),name,meta(count===1?'1 box':count+' boxes'));
      list.append(add(el('li'),choice));
    }
    const addFinding=action('add-finding','Add finding',()=>{
      if (findings().length>=80) { announce('This capture already has 80 findings.',true); return; }
      const finding=editors.createFinding(key);
      findings().push(finding);
      update();
      chooseFinding(finding,true);
    });
    findingsList.replaceChildren(add(el('div','annotation-heading'),h('Findings'),addFinding),
      ...(findings().length?[list]:[meta('Add a finding to start reviewing this capture.')]));
    review.replaceChildren(editors.captureEditor(screenshotReview));
    detail.replaceChildren();

    if (item) {
      const row=findings().indexOf(item);
      const moveFinding=delta=>{
        const all=findings();
        [all[row],all[row+delta]]=[all[row+delta],item];
        update();
        render(delta<0?'finding-up':'finding-down');
      };
      const duplicate=action('duplicate-finding','Duplicate finding',()=>{
        if (findings().length>=80) { announce('This capture already has 80 findings.',true); return; }
        const copy={...structuredClone(item),id:newId('a')};
        findings().splice(row+1,0,copy);
        update();
        chooseFinding(copy,true);
      });
      const remove=action('delete-finding','Delete finding',()=>{
        const count=boxes().filter(box=>box.finding_id===item.id).length;
        const dialog=el('dialog');
        dialog.setAttribute('aria-label','Delete finding');
        dialog.append(h('Delete '+labelOf(item)+'?'),
          p(count ? 'The finding and its '+count+(count===1?' linked rectangle will':' linked rectangles will')+' be removed from this draft.' :
            'This will remove the finding from this draft.'),
          add(el('div','controls'),button('Keep finding','quiet',()=>dialog.close()),
            button('Delete finding','primary',()=>{
              findings().splice(row,1);
              for (const box of boxes().filter(box=>box.finding_id===item.id)) assign(box.id,null);
              draft.finding=findings()[Math.min(row,findings().length-1)]?.id ?? null;
              draft.box=null;
              dialog.close();
              update();
              render('add-finding');
            })));
        detail.append(dialog);
        dialog.addEventListener('close',()=>dialog.remove(),{once:true});
        dialog.showModal();
      });
      const findingForm=editors.findingEditor(item,()=>{
        refreshLabels();
        const drawButton=tools.querySelector('[data-command=draw]');
        drawButton.disabled=item.target_type==='whole_viewport';
        if (drawButton.disabled && tool==='draw') {
          tool='select';
          stage.dataset.tool=tool;
          drawButton.setAttribute('aria-pressed','false');
          tools.querySelector('[data-command=select]').setAttribute('aria-pressed','true');
        }
        const conflict=drawButton.disabled && boxes().some(box=>box.finding_id===item.id);
        scopeWarning.hidden=!conflict;
      });
      findingForm.querySelector('textarea').dataset.command='finding-title';
      const scopeWarning=el('p','criterion-issue','Reassign or delete the linked rectangles before saving this finding as a whole-viewport observation.');
      scopeWarning.hidden=item.target_type!=='whole_viewport' || !boxes().some(box=>box.finding_id===item.id);
      detail.append(h('Edit finding'),findingForm,scopeWarning,add(el('div','controls finding-actions'),
        action('finding-up','Move finding up',()=>moveFinding(-1),row===0),
        action('finding-down','Move finding down',()=>moveFinding(1),row===findings().length-1),duplicate,remove));

      const regionPanel=add(el('section','annotation-regions'),h('Rectangles'));
      const regionList=add(el('div','annotation-region-list'),...boxes().filter(box=>box.finding_id===item.id).map(box=>{
        const index=boxes().indexOf(box);
        const control=button(box.label || 'Rectangle '+(index+1),'quiet',()=>chooseBox(box,true));
        control.setAttribute('aria-pressed',String(box.id===draft.box));
        return control;
      }));
      regionPanel.append(regionList,action('center','Add centred box',()=>{
        apply({x0:300,y0:350,x1:700,y1:650},true);
        render('box');
      },!canDraw));
      const box=selectedBox();
      if (box) {
        const label=el('input');
        label.value=box.label ?? '';
        label.maxLength=80;
        label.onchange=()=>{
          if ((label.value.trim()||undefined)!==box.label) apply({label:label.value.trim()||undefined});
          refreshLabels();
          const selected=regionList.querySelector('[aria-pressed=true]');
          if (selected) selected.textContent=label.value.trim() || 'Rectangle '+(boxes().findIndex(item=>item.id===draft.box)+1);
        };
        const reassignment=el('select');
        for (const finding of findings().filter(finding=>finding.target_type!=='whole_viewport' || finding.id===item.id)) {
          const option=el('option','',labelOf(finding));
          option.value=finding.id;
          reassignment.append(option);
        }
        reassignment.value=box.finding_id;
        reassignment.onchange=()=>{
          apply({finding_id:reassignment.value});
          render('reassign');
        };
        reassignment.dataset.command='reassign';
        const precision=add(el('details','rubric-support'),el('summary','','Precise coordinates'));
        const dimensions=axis=>axis==='x'?capture.width:capture.height;
        const toPixels=(value,edge)=>Math.round(value*dimensions(edge[0])/1000);
        const coords=el('div','coordinates');
        const fields=new Map();
        for (const [edge,name] of Object.entries(edges)) {
          const input=el('input');
          input.type='number';
          input.required=true;
          input.min=0;
          input.max=dimensions(edge[0]);
          input.value=toPixels(box[edge],edge);
          fields.set(edge,input);
          coords.append(add(el('label','form-label'),name+' (px)',input));
        }
        const feedback=meta('');
        feedback.setAttribute('role','status');
        const commit=action('coordinates','Apply coordinates',()=>{
          const currentBox=selectedBox();
          const values={};
          for (const [edge,input] of fields) {
            if (!input.checkValidity()) { feedback.textContent='Enter each edge within the screenshot dimensions.'; input.focus(); return; }
            values[edge]=input.valueAsNumber===toPixels(currentBox[edge],edge) ? currentBox[edge] :
              Math.round(input.valueAsNumber*1000/dimensions(edge[0]));
          }
          if (!validRectangle(values)) { feedback.textContent='Right and bottom must be greater than left and top.'; return; }
          apply(values);
          render('coordinates');
        });
        precision.open=refocus==='coordinates';
        precision.append(coords,commit,feedback);
        regionPanel.append(add(el('label','form-label'),'Rectangle label',label),add(el('label','form-label'),'Move rectangle to finding',reassignment),
          action('remove-box','Remove box',()=>{ apply(null); render('center'); }),precision);
      }
      detail.append(regionPanel);
    }

    function point(event) {
      const rect=image.getBoundingClientRect();
      return {x:clamp(Math.round(1000*(event.clientX-rect.left)/rect.width)),y:clamp(Math.round(1000*(event.clientY-rect.top)/rect.height))};
    }

    function paint(preview) {
      overlay.replaceChildren();
      for (const [index,box] of boxes().entries()) {
        const active=box.id===draft.box;
        const region=place(button('','editor-box',event=>{
          if (tool==='select') chooseBox(box,event.detail===0);
        }),active && preview && gesture?.mode!=='draw' ? preview : box);
        region.dataset.rectangle=box.id;
        region.dataset.number=index+1;
        region.dataset.related=String(box.finding_id===draft.finding);
        region.setAttribute('aria-pressed',String(active));
        if (active) region.dataset.command='box';
        region.onkeydown=event=>{
          const vector={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
          if (!vector || !active || tool!=='select') return;
          event.preventDefault();
          const step=event.shiftKey?10:1;
          apply(move(box,vector[0]*step,vector[1]*step));
          render('box');
        };
        overlay.append(region);
      }
      const box=selectedBox();
      if (preview && gesture?.mode==='draw') overlay.append(place(el('div','editor-box preview-box'),preview));
      if (box && !preview && tool==='select') {
        for (const [corner,[x,y]] of Object.entries(corners)) {
          const handle=el('span','editor-handle');
          handle.dataset.corner=corner;
          handle.style.left=box[x]/10+'%';
          handle.style.top=box[y]/10+'%';
          overlay.append(handle);
        }
      }
      refreshLabels();
    }

    stage.onpointerdown=event=>{
      if (event.button!==0 || gesture || !image.complete || !image.naturalWidth) return;
      if (tool==='pan') {
        if (event.pointerType!=='mouse') return;
        gesture={id:event.pointerId,mode:'pan',x:event.clientX,y:event.clientY,left:viewport.scrollLeft,top:viewport.scrollTop};
      } else {
        const corner=event.target.dataset.corner;
        const region=event.target.dataset.rectangle;
        const original=tool==='select' && (corner ? selectedBox() : boxes().find(box=>box.id===region));
        if (!original && (tool!=='draw' || !selectedFinding() || selectedFinding().target_type==='whole_viewport')) return;
        gesture={id:event.pointerId,mode:tool==='draw'?'draw':corner?'resize':'move',start:point(event),original,corner};
        if (original) {
          draft.finding=original.finding_id;
          draft.box=original.id;
        }
      }
      event.preventDefault();
      stage.setPointerCapture(event.pointerId);
    };

    function position(event) {
      const end=point(event);
      const {mode,start,original,corner}=gesture;
      if (mode==='move') return move(original,end.x-start.x,end.y-start.y);
      if (mode==='resize') {
        const [x,y]=corners[corner];
        const dx=original[x]+end.x-start.x;
        const dy=original[y]+end.y-start.y;
        return {...original,[x]:x==='x0'?clamp(dx,0,original.x1-1):clamp(dx,original.x0+1),
          [y]:y==='y0'?clamp(dy,0,original.y1-1):clamp(dy,original.y0+1)};
      }
      return {x0:Math.min(start.x,end.x),x1:Math.max(start.x,end.x),y0:Math.min(start.y,end.y),y1:Math.max(start.y,end.y)};
    }

    stage.onpointermove=event=>{
      if (gesture?.id!==event.pointerId) return;
      if (gesture.mode==='pan') {
        viewport.scrollLeft=gesture.left+gesture.x-event.clientX;
        viewport.scrollTop=gesture.top+gesture.y-event.clientY;
      } else paint(position(event));
    };
    stage.onpointerup=event=>{
      if (gesture?.id!==event.pointerId) return;
      if (gesture.mode==='pan') { gesture=undefined; return; }
      const result=position(event);
      const {mode,original}=gesture;
      gesture=undefined;
      if (validRectangle(result) && (mode==='draw' || Object.keys(edges).some(edge=>result[edge]!==original[edge]))) {
        apply(result,mode==='draw');
        announce(mode==='draw'?'Rectangle added.':'Rectangle updated.');
      }
      render(mode==='move'?'box':null);
    };
    stage.onpointercancel=stage.onlostpointercapture=()=>{
      if (gesture) { gesture=undefined; render(); }
    };
    paint();
    if (refocus) (root.querySelector('[data-command="'+refocus+'"]:not(:disabled)') ?? viewport).focus({preventScroll:true});
  }

  render();
}
