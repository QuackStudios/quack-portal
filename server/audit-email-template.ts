import {auditEmailContent,type AuditEmailKind} from './audit-email-content.js';
import {auditReadyEmail} from './audit-ready-email.mjs';
import {auditAcknowledgement} from './portal-email-messages.mjs';
export type {AuditEmailKind} from './audit-email-content.js';

type Recipient={email:string;name:string;first_name:string|null;business_name:string|null};

const escape=(text:string)=>text.replace(/[&<>"']/g,character=>({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
})[character]!);

export function auditEmailPreview(row:Recipient,kind:AuditEmailKind,link?:string,assetBase?:string) {
  return kind==='report'?auditReadyEmail(row,link,assetBase):auditAcknowledgement(row,assetBase);
}

// Preserve the original provider payload for attempts started before a template changed.
export function legacyAuditEmail(row:Recipient,kind:AuditEmailKind,link?:string,brandImage?:string) {
  const greeting='Hi '+(row.first_name||row.name)+',';
  const business=row.business_name?' for '+row.business_name:'';
  const report=kind==='report';
  const {subject,title,intro:renderIntro,detail}=auditEmailContent[kind];
  const intro=renderIntro(business);
  const note=report?'Your private link expires after seven days.':'';
  const text=[greeting,intro,detail,...(report?['Open your interactive audit: '+(link||'[Private report link]'),note]:[]),'Quack Studios'].join('\n\n');
  const html=renderAuditEmail({greeting,subject,title,intro,detail,note,report,link,brandImage});
  return {to:row.email,subject,text,html};
}

type Layout={greeting:string;subject:string;title:string;intro:string;detail:string;note:string;report:boolean;link?:string;brandImage?:string};

// HTML and inline styles are kept here so email design does not change delivery logic.
function renderAuditEmail({greeting,subject,title,intro,detail,note,report,link,brandImage}:Layout) {
  const actionStyle='display:inline-block;padding:15px 23px;border-radius:6px;background:#dce0b3;color:#22231e;font-weight:bold;text-decoration:none;';
  const action=link?`<a href="${escape(link)}" style="${actionStyle}">Open your interactive audit</a>`
    :`<span style="${actionStyle}">Open your interactive audit</span>`;
  const logo=brandImage?`<img src="${escape(brandImage)}" width="144" alt="Quack Studios" style="display:block;width:144px;max-width:100%;height:auto;margin:0 0 16px;border:0">`:'';
  return `<!doctype html>
<html lang="en-AU"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(subject)}</title></head>
<body style="margin:0;background:#f8f7f3;color:#22231e;font:16px/1.6 Arial,sans-serif">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#f8f7f3"><tr><td align="center" style="padding:30px 14px">
<!--[if mso]><table role="presentation" width="600" cellspacing="0" cellpadding="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;border:1px solid #d5d4ca;border-radius:12px;overflow:hidden;text-align:left;background:#fff">
<tr><td style="padding:28px 28px 32px;background:#242722;color:#f8f7f3;border-top:5px solid #dce0b3">
${logo}<p style="margin:0 0 24px;color:#dce0b3;font-size:16px;font-weight:bold">Quack Studios</p>
<h1 style="margin:0;font:normal 39px/1.05 Georgia,serif;letter-spacing:-.025em">${escape(title)}</h1>
</td></tr>
<tr><td style="padding:28px;color:#22231e;overflow-wrap:anywhere">
<p style="margin:0 0 13px">${escape(greeting)}</p><p style="margin:0 0 13px">${escape(intro)}</p><p style="margin:0">${escape(detail)}</p>
${report?`<p style="margin:24px 0 12px">${action}</p><p style="margin:0;color:#5d6055;font-size:14px">${escape(note)}</p>`:''}
</td></tr>
<tr><td style="padding:16px 28px;border-top:1px solid #d5d4ca;color:#5d6055;font-size:13px">You’re receiving this email because you requested a website audit from Quack Studios.</td></tr>
</table><!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;
}
