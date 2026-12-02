import {mkdir, writeFile} from 'node:fs/promises';
import {auditEmail, authActions, authAssetOrigins, authEmail, clientInvitation} from './templates.mjs';

const review = new URL('./review/', import.meta.url);
const liveAuth = new URL('./supabase/', import.meta.url);
const stagingAuth = new URL('./staging/',liveAuth);
await Promise.all([mkdir(review,{recursive:true}),mkdir(stagingAuth,{recursive:true})]);

const sample={email:'maya@example.invalid',name:'Maya Chen',first_name:'Maya',business_name:'Fieldwork Studio'};
const examples=[
  ['audit-received','Audit acknowledgement','Resend',auditEmail(sample,'acknowledgement')],
  ['audit-ready','Completed audit','Resend',auditEmail(sample,'report','https://example.invalid/audit/shared/sample-report#sample')],
  ['portal-invitation','Client Portal invitation','Resend',clientInvitation(sample.first_name,sample.business_name,'https://example.invalid/invite/sample','../../src/')],
  ['auth-invitation','Account setup invitation','Supabase Auth',authEmail('invite','https://example.invalid/#auth=type=invite&token_hash=preview')],
  ['password-recovery','Password recovery','Supabase Auth',authEmail('recovery','https://example.invalid/#auth=type=recovery&token_hash=preview')],
  ['account-confirmation','Account confirmation','Supabase Auth · public signup disabled',authEmail('confirmation','https://example.invalid/verify/sample')],
];
const writes=[];
for(const [slug,,,message] of examples) {
  writes.push(writeFile(new URL(slug+'.html',review),message.html),writeFile(new URL(slug+'.txt',review),message.text+'\n'));
}
for(const name of Object.keys(authActions)) {
  const production=authEmail(name,undefined,authAssetOrigins.production+'/');
  const staging=authEmail(name,undefined,authAssetOrigins.staging+'/');
  writes.push(writeFile(new URL(name+'.html',liveAuth),production.html),
    writeFile(new URL(name+'.txt',liveAuth),production.text+'\n'),
    writeFile(new URL(name+'.html',stagingAuth),staging.html));
}

const e=x=>x.replace(/&/g,'&amp;').replace(/</g,'&lt;');
const attribute=x=>e(x).replace(/"/g,'&quot;');
const nav=examples.map(([slug,title])=>'<a href="#'+slug+'">'+e(title)+'</a>').join('');
const collection=examples.map(([slug,title,source,message])=>
  '<section id="'+slug+'" aria-labelledby="'+slug+'-heading"><header class="example"><div><h2 id="'+slug+'-heading">'+e(title)+
  '</h2><p>'+e(source)+' · '+e(message.subject)+'</p></div><a href="'+slug+'.txt">Plain text</a></header>'+
  '<iframe class="message" title="'+e(title)+' email" sandbox="allow-same-origin" loading="lazy" srcdoc="'+attribute(message.html)+'"></iframe></section>').join('');

const page='<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
  '<title>Quack Studios | Transactional email review</title><style>'+
  ':root{color-scheme:light;--paper:#ffffff;--ink:#111111;--muted:#595959;--rule:#e2e2e2;--accent:#eeeeee}*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.5 "Segoe UI",Arial,sans-serif}'+
  'header,nav,main{max-width:1000px;margin:auto}.top{padding:32px 24px 26px;border-bottom:1px solid var(--rule)}.brand{font-weight:750;letter-spacing:-.045em;font-size:20px}'+
  'h1,h2{font-family:Georgia,serif;font-weight:400;letter-spacing:-.035em;margin:0}h1{font-size:clamp(40px,7vw,70px);line-height:1.04;margin:19px 0 8px}h2{font-size:28px;line-height:1.1}p{margin:5px 0;color:var(--muted)}'+
  '.tools{max-width:1000px;margin:auto;padding:12px 24px;display:flex;flex-wrap:wrap;align-items:center;gap:12px;border-bottom:1px solid var(--rule);background:var(--paper)}.controls{display:flex;gap:5px}button{font:inherit;color:inherit;border:1px solid var(--rule);background:none;padding:6px 11px;cursor:pointer}button[aria-pressed=true]{background:var(--accent);border-color:#a0a0a0}'+
  'nav{display:flex;flex-wrap:wrap;gap:7px 15px;padding:12px 24px 4px}a{color:inherit;text-underline-offset:3px}a:focus-visible,button:focus-visible{outline:2px solid #555555;outline-offset:3px}main{padding:0 24px 45px}section{border-top:1px solid var(--rule);margin-top:24px;padding-top:15px}.example{display:flex;justify-content:space-between;align-items:baseline;gap:18px;margin-bottom:11px}.example a{white-space:nowrap;font-size:13px}.example p{font-size:13px}.message{display:block;width:100%;max-width:760px;min-height:450px;margin:auto;border:0;background:#f4f4f4}.mobile .message{max-width:390px}@media(max-width:540px){.top,.tools,nav,main{padding-left:12px;padding-right:12px}.example{gap:9px}}'+
  '</style></head><body><header class="top"><span class="brand">Quack Studios.</span><h1>Transactional emails</h1><p>Design review · Fictional preview data</p></header>'+
  '<div class="tools"><div class="controls" role="group" aria-label="Preview width"><button type="button" aria-pressed="true" data-width="desktop">Desktop</button><button type="button" aria-pressed="false" data-width="mobile">Mobile</button></div></div>'+
  '<nav aria-label="Email templates">'+nav+'</nav><main>'+collection+'</main>'+
  '<script>const frames=[...document.querySelectorAll(".message")],buttons=[...document.querySelectorAll("button[data-width]")];'+
  'function size(f){const doc=f.contentDocument;if(doc?.readyState==="complete")f.style.height=doc.body.scrollHeight+"px"}'+
  'frames.forEach(f=>{f.addEventListener("load",()=>size(f));new ResizeObserver(()=>size(f)).observe(f)});'+
  'buttons.forEach(button=>button.addEventListener("click",()=>{document.body.classList.toggle("mobile",button.dataset.width==="mobile");buttons.forEach(b=>b.setAttribute("aria-pressed",String(button===b)))}));'+
  '</script></body></html>';
writes.push(writeFile(new URL('index.html',review),page));
await Promise.all(writes);
