import { mountReport } from './audit-report.mjs';
import { add, el, frame, p, title } from './audit-dom.mjs';

const root = document.querySelector('#app');
const path = '/api/audit-shares/' + encodeURIComponent(location.pathname.split('/').at(-1));

async function openShare() {
  const fragment = location.hash.slice(1);
  if (/^(?:[A-Za-z0-9_-]{43}|[a-f0-9]{64})$/.test(fragment)) {
    history.replaceState(null, '', location.pathname);
    const session = await fetch(path + '/session', {
      method: 'POST', cache: 'no-store', credentials: 'same-origin',
      headers: { Authorization: 'Bearer ' + fragment }
    });
    if (!session.ok) throw new Error();
  }
  const response = await fetch(path, { cache: 'no-store', credentials: 'same-origin' });
  if (!response.ok) throw new Error();
  const {report,revision} = await response.json();
  mountReport(root,report,{revision,submitPro:async body => {
    const response = await fetch(path+'/pro-request',{method:'POST',credentials:'same-origin',cache:'no-store',
      headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    if (!response.ok) throw Object.assign(new Error('Request failed'),{status:response.status});
  }});
}

openShare().catch(() => {
  frame(root, 'Website Experience Audit');
  root.append(add(el('main', 'review-main'), title('Audit link unavailable'),
    p('Open the original shared link. If it has expired or been revoked, request a new link from Quack Studios.')));
});
