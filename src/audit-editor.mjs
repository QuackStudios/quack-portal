import { captureKeys, imageSource, validRectangle, viewNames } from './audit-model.mjs';
import { add, button, el, h, meta, p, place } from './audit-dom.mjs';

const corners = { nw: ['x0', 'y0'], ne: ['x1', 'y0'], se: ['x1', 'y1'], sw: ['x0', 'y1'] };
const clamp = (value, low = 0, high = 1000) => Math.min(high, Math.max(low, value));
const asBox = (a, b) => ({
  x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y),
  x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y)
});
function moved(box, dx, dy) {
  dx = clamp(dx, -box.x0, 1000 - box.x1);
  dy = clamp(dy, -box.y0, 1000 - box.y1);
  return { x0: box.x0 + dx, x1: box.x1 + dx, y0: box.y0 + dy, y1: box.y1 + dy };
}
function resized(box, corner, point) {
  const [x, y] = corners[corner];
  return { ...box, [x]: x === 'x0' ? clamp(point.x, 0, box.x1 - 1) : clamp(point.x, box.x0 + 1),
    [y]: y === 'y0' ? clamp(point.y, 0, box.y1 - 1) : clamp(point.y, box.y0 + 1) };
}

export function mountEditor(root, report, update, announce, editors) {
  const keys = captureKeys(report);
  if (!keys.length) {
    root.append(p('There are no captures to annotate. You can still review the written and measured evidence.'));
    return;
  }
  let key = keys[0];
  let findingId = '';
  let boxId = '';
  let zoom = 0;
  let pan = false;
  let forceDraw = false;
  let gesture;
  const images = new Map();
  let previousViewport;
  let renderedKey;
  let renderedZoom;
  const undo = [];
  const redo = [];
  const boxes = report.strategy.reviewed_annotations ??= [];
  const nav = el('nav', 'tabs');
  nav.setAttribute('aria-label', 'Screenshots');
  const area = el('div', 'review-grid');
  root.append(nav, area);
  const findings = () => report.strategy.screenshot_reviews[key].findings ?? [];
  for (const box of boxes) box.id ??= 'box-' + crypto.randomUUID();
  const selectedBox = () => boxes.find(box => box.id === boxId);
  function assign(id, next) {
    const index = boxes.findIndex(box => box.id === id);
    if (index >= 0) {
      if (next) boxes[index] = next;
      else boxes.splice(index,1);
    } else if (next) boxes.push(next);
    update();
  }
  function apply(next, create = false) {
    const previous = create ? null : selectedBox();
    if (!previous && next && boxes.length >= 240) {
      announce('This report has reached its limit of 240 annotations.',true);
      return;
    }
    const id = previous?.id ?? 'box-' + crypto.randomUUID();
    const value = next && { ...previous, ...next, id, image_id: key, finding_id: findingId, image_hash: report.images[key].sha256, verification: 'verified' };
    undo.push({ key, id, previous, value });
    redo.length = 0;
    assign(id,value);
    boxId = value ? id : '';
    announce(value ? 'Annotation updated. Save the draft to keep it.' : 'Annotation removed.');
  }
  function replay(from, to, direction) {
    const item = from.pop();
    if (!item) return;
    const value = item[direction];
    if (value && !report.strategy.screenshot_reviews[item.key].findings.some(finding => finding.id === value.finding_id && finding.target_type !== 'whole_viewport')) {
      announce('Restore the original finding before restoring this annotation.',true);
      return;
    }
    to.push(item);
    key = item.key;
    findingId = (value ?? item.previous ?? item.value).finding_id;
    boxId = value ? item.id : '';
    assign(item.id,value);
    render(document.activeElement?.dataset.command);
    announce(direction === 'previous' ? 'Last annotation edit undone.' : 'Annotation edit restored.');
  }
  for (const view of keys) {
    const tab = button(viewNames[view], 'quiet', () => {
      key = view;
      findingId = '';
      boxId = '';
      zoom = 0;
      render();
    });
    tab.dataset.view = view;
    nav.append(tab);
  }

  function render(refocus) {
    gesture = undefined;
    for (const tab of nav.children) tab.setAttribute('aria-pressed', String(tab.dataset.view === key));
    const review = report.strategy.screenshot_reviews[key];
    const capture = report.images[key];
    const options = findings().filter(finding => finding.target_type !== 'whole_viewport');
    if (!options.some(finding => finding.id === findingId)) findingId = options[0]?.id ?? '';
    if (!images.has(key)) {
      const currentImage = el('img');
      currentImage.src = imageSource(report, key);
      currentImage.alt = viewNames[key] + ' original capture';
      currentImage.width = capture.width;
      currentImage.height = capture.height;
      images.set(key, currentImage);
    }
    const image = images.get(key);
    const scroll = renderedKey === key && renderedZoom === zoom
      ? [previousViewport.scrollLeft, previousViewport.scrollTop] : null;
    const stage = add(el('div', 'image-stage editor-stage'), image);
    stage.dataset.draw = String(Boolean(findingId) && !pan);
    stage.dataset.forceDraw = String(forceDraw);
    stage.dataset.pan = String(pan);
    const viewport = add(el('div', 'editor-viewport'), stage);
    const width = zoom || (key === 'mobile' ? Math.min(400, capture.width) : null);
    if (width) {
      stage.style.width = width + 'px';
      if (!zoom) stage.style.maxWidth = '100%';
    }
    viewport.tabIndex = 0;
    viewport.setAttribute('aria-label', 'Scrollable screenshot workspace');
    const toolbar = el('div', 'controls editor-toolbar');
    function command(name, label, action, disabled = false) {
      const control = button(label, 'quiet', action);
      control.dataset.command = name;
      control.disabled = disabled;
      toolbar.append(control);
    }
    const setZoom = (name, factor) => {
      const scale = stage.getBoundingClientRect().width;
      const initial = zoom || scale;
      const next = Math.round(initial * factor);
      if (factor === 1) zoom = capture.width;
      else zoom = clamp(next, 160, Math.max(2400, capture.width * 2));
      render(name);
    };
    command('fit', 'Fit', () => { zoom = 0; render('fit'); });
    command('out', 'Zoom out', () => setZoom('out', .8));
    command('in', 'Zoom in', () => setZoom('in', 1.25));
    command('original', 'Actual size', () => setZoom('original', 1));
    command('pan', pan ? 'Draw & edit' : 'Pan screenshot', () => { pan = !pan; render('pan'); });
    command('draw',forceDraw ? 'Cancel drawing' : 'Draw new box', () => {
      forceDraw = !forceDraw;
      pan = false;
      render('draw');
    },!findingId);
    command('undo', 'Undo', () => replay(undo, redo, 'previous'), !undo.length);
    command('redo', 'Redo', () => replay(redo, undo, 'value'), !redo.length);

    const select = el('select');
    for (const finding of options) {
      const option = el('option', '', finding.label);
      option.value = finding.id;
      select.append(option);
    }
    select.value = findingId;
    select.onchange = () => {
      findingId = select.value;
      if (selectedBox()) apply(selectedBox());
      render('finding');
    };
    select.dataset.command = 'finding';
    const side = el('aside', 'editor-side');
    const point = event => {
      const rect = image.getBoundingClientRect();
      return { x: clamp(Math.round(1000 * (event.clientX - rect.left) / rect.width)),
        y: clamp(Math.round(1000 * (event.clientY - rect.top) / rect.height)) };
    };
    const overlay = el('div', 'editor-overlay');
    const current = options.find(finding => finding.id === findingId);
    const editor = add(el('fieldset'), el('legend', '', 'Screenshot callout'));
    const boxPicker = el('select');
    boxPicker.dataset.command = 'box-picker';
    boxPicker.append(el('option','','Draw a new annotation'));
    boxPicker.firstChild.value = '';
    const viewBoxes = boxes.filter(box => box.image_id === key);
    viewBoxes.forEach((box,index) => {
      const option = el('option','',box.label || 'Annotation ' + (index+1));
      option.value = box.id;
      boxPicker.append(option);
    });
    boxPicker.value = boxId;
    boxPicker.onchange = () => {
      boxId = boxPicker.value;
      if (selectedBox()) findingId = selectedBox().finding_id;
      render('box-picker');
    };
    const nextFinding = button('Add finding','quiet',() => {
      const finding = editors.createFinding(key);
      review.findings.push(finding);
      findingId = finding.id;
      boxId = '';
      editors.refreshFindings();
      update();
      render();
      const edit = area.querySelector('.annotation-finding');
      edit.open = true;
      edit.querySelector('textarea').focus();
    });
    if (current) {
      editor.append(h(current.label), p(current.observation),
        add(el('div', 'detail'), h('Recommended next step'), p(current.recommendation)));
      const geometry = el('div', 'coordinates');
      const fields = {};
      const coordStatus = meta('');
      const labels = { x0: 'Left', y0: 'Top', x1: 'Right', y1: 'Bottom' };
      const toPixels = (value, axis) => Math.round(value * (axis === 'x' ? capture.width : capture.height) / 1000);
      for (const [field, label] of Object.entries(labels)) {
        const input = el('input');
        input.type = 'number';
        input.min = 0;
        input.max = field[0] === 'x' ? capture.width : capture.height;
        input.step = 1;
        input.disabled = !selectedBox();
        if (selectedBox()) input.value = toPixels(selectedBox()[field], field[0]);
        fields[field] = input;
        geometry.append(add(el('label', 'form-label'), label + ' (px)', input));
      }
      const applyCoords = button('Apply coordinates', 'quiet', () => {
        const values = Object.fromEntries(Object.entries(fields).map(([field, input]) => [field, input.valueAsNumber]));
        if (!Object.values(fields).every(input => input.value && input.checkValidity())) {
          coordStatus.textContent = 'Enter all four edges within the image dimensions.';
          return;
        }
        const next = Object.fromEntries(Object.entries(values).map(([field, value]) => [
          field, value === toPixels(selectedBox()[field], field[0]) ? selectedBox()[field]
            : Math.round(value * 1000 / (field[0] === 'x' ? capture.width : capture.height))
        ]));
        if (!validRectangle(next)) {
          coordStatus.textContent = 'Right and bottom must be greater than left and top.';
          return;
        }
        apply(next);
        render('coordinates');
      });
      applyCoords.disabled = !selectedBox();
      applyCoords.dataset.command = 'coordinates';
      const remove = button('Remove box', 'quiet', () => { apply(null); render('finding'); });
      remove.disabled = !selectedBox();
      const centre = button('Add centred box', 'quiet', () => {
        apply({ x0: 300, y0: 350, x1: 700, y1: 650 },true);
        render('box');
      });
      if (selectedBox()) {
        const label = el('input');
        label.maxLength = 80;
        label.value = selectedBox().label ?? '';
        label.onchange = () => {
          const next = {...selectedBox(),label:label.value.trim() || undefined};
          apply(next);
          render('label');
        };
        label.dataset.command = 'label';
        editor.append(add(el('label','form-label'),'Annotation label',label));
      }
      editor.append(geometry, add(el('div', 'controls'), applyCoords, remove, centre), coordStatus);
      if (editors) {
        const edit = add(el('details','scope-details annotation-finding'),el('summary','','Edit finding'),editors.findingEditor(current));
        editor.append(edit);
      }
    } else editor.append(p('This capture has no element or region findings. Its written review remains available.'));
    side.append(...(editors ? [nextFinding] : []),editor, add(el('details', 'scope-details'), el('summary', '', 'Screenshot review'),
      h('Observation'), p(review.observation), h('Significance'), p(review.significance), h('Recommended action'), p(review.action),
      ...findings().filter(finding => finding.target_type === 'whole_viewport').map(finding => add(el('div', 'detail'), h(finding.label), p(finding.observation), p(finding.recommendation)))));
    stage.append(overlay);
    function draw(preview) {
      overlay.replaceChildren();
      for (const box of boxes.filter(item => item.image_id === key && item.id !== boxId)) {
        const ghost = place(el('div', 'editor-box'), box);
        ghost.dataset.other = box.id;
        ghost.style.opacity = '.52';
        ghost.title = options.find(finding => finding.id === box.finding_id)?.label ?? '';
        overlay.append(ghost);
      }
      const box = preview ?? selectedBox();
      if (!box) return;
      const region = place(el('div', 'editor-box'), box);
      region.tabIndex = 0;
      region.dataset.command = 'box';
      region.dataset.preview = String(Boolean(preview));
      region.setAttribute('aria-label', 'Selected box. Arrow keys move it. Hold Shift for larger steps.');
      region.addEventListener('keydown', event => {
        const vector = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
        if (!vector) return;
        event.preventDefault();
        const step = event.shiftKey ? 10 : 1;
        apply(moved(box, vector[0] * step, vector[1] * step));
        render('box');
      });
      overlay.append(region);
      if (preview) return;
      for (const [corner, [x, y]] of Object.entries(corners)) {
        const handle = button('', 'editor-handle', () => {});
        handle.dataset.corner = corner;
        handle.style.left = box[x] / 10 + '%';
        handle.style.top = box[y] / 10 + '%';
        handle.setAttribute('aria-label', 'Resize ' + corner.toUpperCase() + ' corner');
        handle.tabIndex = -1;
        overlay.append(handle);
      }
    }
    stage.addEventListener('pointerdown', event => {
      if (pan || !findingId || event.button !== 0 || !image.complete || !image.naturalWidth || gesture) return;
      const other = event.target.dataset.other;
      if (other && !forceDraw) {
        boxId = other;
        findingId = selectedBox().finding_id;
        render('box');
        return;
      }
      const start = point(event);
      gesture = { start, id: event.pointerId, corner: event.target.dataset.corner,
        original: selectedBox(), mode: forceDraw ? 'draw' : event.target.dataset.corner ? 'size' : event.target.classList.contains('editor-box') ? 'move' : 'draw' };
      stage.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    function position(event) {
      const end = point(event);
      if (gesture.mode === 'size') {
        const [x, y] = corners[gesture.corner];
        return resized(gesture.original, gesture.corner, {
          x: gesture.original[x] + end.x - gesture.start.x,
          y: gesture.original[y] + end.y - gesture.start.y
        });
      }
      if (gesture.mode === 'move') return moved(gesture.original, end.x - gesture.start.x, end.y - gesture.start.y);
      return asBox(gesture.start, end);
    }
    stage.addEventListener('pointermove', event => {
      if (gesture?.id === event.pointerId) draw(position(event));
    });
    stage.addEventListener('pointerup', event => {
      if (gesture?.id !== event.pointerId) return;
      const result = position(event);
      const creating = gesture.mode === 'draw';
      gesture = undefined;
      if (validRectangle(result) && (creating || ['x0', 'y0', 'x1', 'y1'].some(edge => result[edge] !== selectedBox()?.[edge]))) {
        forceDraw = false;
        apply(result,creating);
        render();
      } else draw();
    });
    for (const eventName of ['pointercancel', 'lostpointercapture']) {
      stage.addEventListener(eventName, () => { if (gesture) { gesture = undefined; draw(); } });
    }
    draw();
    area.replaceChildren(add(el('div'), meta('Drag on the screenshot to draw. Drag the box to move it or use a corner to resize. Use pixel fields for precise placement.'),
      ...(current ? [add(el('label', 'form-label finding-select'), 'Finding', select)] : []),
      add(el('label','form-label finding-select'),'Annotation',boxPicker),toolbar, viewport, add(el('div', 'editor-caption'), meta(review.url), meta(capture.width + ' × ' + capture.height + ' px'))), side);
    [previousViewport, renderedKey, renderedZoom] = [viewport, key, zoom];
    if (scroll) [viewport.scrollLeft, viewport.scrollTop] = scroll;
    if (refocus) (area.querySelector('[data-command="' + refocus + '"]:not(:disabled)') ?? viewport).focus({ preventScroll: true });
  }
  render();
}
