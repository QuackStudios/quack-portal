export function el(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined && content !== null) node.textContent = content;
  return node;
}

export function add(node, ...children) {
  node.append(...children);
  return node;
}

export function button(label, className, action) {
  const node = el('button', className, label);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

export function link(label, href, className = 'quiet') {
  const node = el('a', className, label);
  node.href = href;
  return node;
}

export const p = text => el('p', '', text);
export const meta = text => el('p', 'meta', text);
export const h = text => el('h3', '', text);
export const title = text => el('h1', '', text);

export function brand() {
  const mark = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  mark.setAttribute('viewBox', '0 0 48 48');
  mark.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(mark.namespaceURI, 'path');
  path.setAttribute('fill', 'currentColor');
  path.setAttribute('fill-rule', 'evenodd');
  path.setAttribute('d', 'M4 27h8c5 0 8-3 8-7a9 9 0 0 1 17-3l8 3-8 3v4c0 8-6 13-14 13h-6C9 40 4 35 4 29zm26-10a1.35 1.35 0 1 0 0 2.7 1.35 1.35 0 0 0 0-2.7');
  mark.append(path);
  return add(el('div', 'brand'), add(el('span', 'brand-mark'), mark), el('span', '', 'Quack Studios'));
}

export function frame(root, heading, ...actions) {
  const top = add(el('header', 'masthead'), brand(), el('span', 'mast-title', heading), add(el('div', 'mast-actions'), ...actions));
  root.replaceChildren(top);
  return top;
}

export function place(node, box) {
  node.style.left = box.x0 / 10 + '%';
  node.style.top = box.y0 / 10 + '%';
  node.style.width = (box.x1 - box.x0) / 10 + '%';
  node.style.height = (box.y1 - box.y0) / 10 + '%';
  return node;
}
