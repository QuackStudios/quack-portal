const subject = 'Your Quack Studios website audit is ready';
const detail = 'The interactive report takes you through the findings and the improvements we’d tackle first.';
const actionLabel = 'View the interactive audit';
const note = 'This private link expires after seven days. It opens directly in your browser.';
const footer = 'You’re receiving this because you requested a website audit from Quack Studios.';
const features = [
  ['findings', 'Findings', 'See what’s working and where visitors may run into friction.'],
  ['priorities', 'Priorities', 'See the changes we’d put first and why.'],
];

const sans = "'Segoe UI', Arial, Helvetica, sans-serif";
const serif = "'Times New Roman', Georgia, serif";
const escape = value => value.replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);
const table = 'role="presentation" cellspacing="0" cellpadding="0" border="0"';

const narrow = `
  .outside{padding:16px 3.5%!important}
  .cover{padding-top:30px!important}
  .pad{padding-left:6.4%!important;padding-right:6.4%!important}
  .brand{font-size:19px!important}
  .service{font-size:11px!important;letter-spacing:.13em!important}
  .headline{font-size:37px!important;font-size:clamp(37px,10.8vw,54px)!important;line-height:.99!important;margin:32px 0!important}
  .copy{font-size:16px!important;line-height:1.42!important}
  .detail{margin-bottom:25px!important}
  .feature{padding:15px 0!important}
  .icon-cell{padding-right:10px!important}
  .icon-tile{width:36px!important;min-width:29px!important;height:36px!important}
  .icon{width:19px!important;height:19px!important}
  .feature-title{font-size:19px!important;padding-right:9px!important}
  .feature-copy{padding-left:12px!important;font-size:13px!important;letter-spacing:0!important}
  .action-space{padding-top:21px!important}
  .button-text{padding:14px 18px!important;font-size:16px!important}
  .arrow{margin-left:10px!important;width:18px!important;height:18px!important}
  .note{margin:23px 0!important}
  .foot{padding-bottom:24px!important}
`;
const dark = `
  .canvas{background-color:#141414!important;background-image:none!important}
  .paper{background-color:#1d1d1d!important;background-image:none!important;box-shadow:0 22px 37px -10px #0007,inset 0 1px 0 #fff2!important}
  .ink,.feature-title{color:#f5f5f5!important}
  .muted,.feature-copy{color:#c7c7c7!important}
  .rule,.feature-divider{border-color:#424242!important}
  .icon-tile{background-color:#e7e6e4!important}
  .button{background-color:#ededed!important;background-image:none!important;border-color:#ededed!important}
  .button-text{color:#111111!important}
  .arrow{filter:invert(1)}
`;

function featureRow([icon, label, description], index, assetBase) {
  const padding = index ? '17px 0 0' : '29px 0 19px';
  const tile = assetBase ? `<td class="icon-cell" style="padding-right:24px">
      <table ${table}><tr><td class="icon-tile" align="center" valign="middle" width="56" height="51" bgcolor="#eeedeb" style="width:56px;min-width:46px;height:51px;background:#eeedeb;border-radius:12px">
        <img class="icon" src="${escape(assetBase)}audit-ready-${icon}.png" width="27" height="27" alt="" style="display:block;width:27px;height:27px;border:0">
      </td></tr></table>
    </td>` : '';
  return `<tr><td class="feature rule" style="padding:${padding};border-top:1px solid #c9c7c5">
    <table ${table} width="100%" style="width:100%;border-collapse:collapse"><tr>${tile}
      <td class="feature-title" width="25%" style="width:25%;padding-right:12px;font:normal 26px/1.1 ${serif};color:#111111">${label}</td>
      <td width="60.5%" style="width:60.5%">
        <table ${table} width="100%" style="width:100%"><tr>
          <td aria-hidden="true" width="1" valign="middle" style="width:1px"><div class="feature-divider" style="height:30px;border-left:1px solid #c9c7c5"></div></td>
          <td class="feature-copy" style="padding-left:36px;font:15.5px/1.45 ${sans};letter-spacing:.022em;color:#292827">${description}</td>
        </tr></table>
      </td>
    </tr></table>
  </td></tr>`;
}

/** @param {{label:string,url?:string,emphasis?:string}} action @param {string} assetBase @param {number} top */
function emailAction({label, url, emphasis}, assetBase, top) {
  const arrow = assetBase ? `<img class="arrow" src="${escape(assetBase)}audit-ready-arrow.png" width="24" height="24" alt="" style="display:inline-block;vertical-align:middle;width:24px;height:24px;margin-left:27px;border:0">` : '';
  const caption = escape(label) + (emphasis ? ` <strong style="font-weight:700">${escape(emphasis)}</strong>` : '') + arrow;
  const style = `display:block;padding:16px 31px;font:19.5px/1.34 ${sans};letter-spacing:.018em;color:#ffffff;text-decoration:none`;
  const element = url
    ? `<a class="button-text" href="${escape(url)}" style="${style}">${caption}</a>`
    : `<span class="button-text" style="${style}">${caption}</span>`;
  return `<table ${table}><tr><td class="action-space" style="padding-top:${top}px">
    <table ${table}><tr><td class="button" bgcolor="#222221" style="background:#222221;background-image:linear-gradient(125deg,#1c1c1b,#252524 59%,#1c1c1b);border:1px solid #1d1d1c;border-radius:2px;box-shadow:0 14px 24px -6px #0006;mso-padding-alt:16px 31px;text-align:center">${element}</td></tr></table>
  </td></tr></table>`;
}

/** @param {{subject:string, service:string, title:[string,string], preheader:string,
 * greeting?:string, paragraphs:string[], features?:string[][],
 * action?:{label:string,url?:string,emphasis?:string}, note:string, footer:string}} message
 * @param {string} [assetBase]
 */
export function renderPaperEmail({subject, service, title, preheader, greeting, paragraphs, features, action, note, footer}, assetBase = '') {
  const spacing = features
    ? {cover:44, headline:'48px 0 36px', action:40, note:'34px 0 34px', foot:34, mobile:''}
    : greeting && action
      ? {cover:52, headline:'56px 0 44px', action:48, note:'42px 0 38px', foot:42, mobile:`
  .cover{padding-top:34px!important}
  .headline{margin:36px 0!important}
  .action-space{padding-top:25px!important}
  .note{margin:27px 0!important}
  .foot{padding-bottom:28px!important}
`}
      : {cover:72, headline:'80px 0 56px', action:60, note:action?'58px 0 62px':'78px 0 62px', foot:74, mobile:`
  .cover{padding-top:38px!important}
  .headline{margin:44px 0 39px!important}
  .action-space{padding-top:30px!important}
  .note{margin:${action ? 30 : 40}px 0 32px!important}
  .foot{padding-bottom:34px!important}
`};
  const paper = assetBase ? `background-image:url('${escape(assetBase)}audit-ready-paper.jpg');background-repeat:no-repeat;background-size:100% auto;background-position:center top;` : '';
  const copy = [
    ...(greeting ? [`<p class="copy ink" style="margin:0 0 22px;font:19px/1.38 ${sans};color:#111111">${escape(greeting)}</p>`] : []),
    ...paragraphs.map((paragraph, index) => {
      const last = index === paragraphs.length - 1;
      const detail = last && features;
      const spacing = detail ? '32px' : last ? '0' : '18px';
      return `<p class="copy ${detail ? 'detail ' : ''}ink" style="margin:0 0 ${spacing};${last ? 'max-width:510px;' : ''}font:17.5px/1.43 ${sans};color:#111111">${escape(paragraph)}</p>`;
    }),
  ];
  const content = [
    ...copy,
    ...(features ? [`<table ${table} width="100%" style="width:100%;border-collapse:collapse">${features.map((feature, index) => featureRow(feature, index, assetBase)).join('')}</table>`] : []),
    ...(action ? [emailAction(action, assetBase, spacing.action)] : []),
  ];
  return `<!doctype html>
<html lang="en-AU">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <title>${escape(subject)}</title>
  <style>
    :root{color-scheme:light dark;supported-color-schemes:light dark}
    .button-text:focus-visible{outline:2px solid #737170;outline-offset:3px}
    @media screen and (max-width:560px){${narrow}${spacing.mobile}}
    @media(prefers-color-scheme:dark){${dark}}
  </style>
</head>
<body class="canvas" style="margin:0;padding:0;background:#e3e1e1;color:#111111;font-family:${sans}">
  <div aria-hidden="true" style="display:none!important;visibility:hidden;opacity:0;height:0;max-height:0;overflow:hidden;mso-hide:all">${escape(preheader)}</div>
  <table ${table} class="canvas" bgcolor="#e3e1e1" width="100%" style="background:#e3e1e1;background-image:radial-gradient(ellipse at 50% 42%,#eceaea,#e0dede 100%)"><tr><td class="outside" align="center" style="padding:34px 4%">
    <!--[if mso]><table role="presentation" width="670" cellspacing="0" cellpadding="0" border="0"><tr><td><![endif]-->
    <table ${table} class="paper" width="100%" bgcolor="#f7f6f6" style="max-width:670px;text-align:left;background-color:#f7f6f6;${paper}border-radius:2px;box-shadow:0 22px 37px -10px #0006,0 4px 16px #0001,inset 0 1px 0 #fffc">
      <tr><td class="pad cover" style="padding:${spacing.cover}px 8.8% 0">
        <table ${table} width="100%" style="width:100%"><tr>
          <td class="brand ink" style="padding-right:7px;font:700 23px/1.22 ${sans};letter-spacing:-.03em;color:#111111">Quack Studios.</td>
          <td class="service muted" align="right" style="font:11px/1.3 ${sans};letter-spacing:.31em;color:#454443;text-transform:uppercase">${escape(service)}</td>
        </tr></table>
        <h1 class="headline ink" aria-label="${escape(title.join(' '))}" style="margin:${spacing.headline};font:normal 65px/.95 ${serif};letter-spacing:-.02em;color:#111111"><span style="letter-spacing:-.039em">${escape(title[0])}</span><br>${escape(title[1])}</h1>
      </td></tr>
      <tr><td class="pad content" style="padding:0 8.8%;overflow-wrap:anywhere">
        ${content.join('\n        ')}
        <p class="note muted" style="margin:${spacing.note};font:italic 16.5px/1.4 ${serif};color:#373635">${escape(note)}</p>
      </td></tr>
      <tr><td class="pad foot" style="padding:0 8.8% ${spacing.foot}px">
        <table ${table} width="100%"><tr><td class="muted rule" style="border-top:1px solid #c9c7c5;padding-top:16px;font:12px/1.4 ${sans};letter-spacing:.048em;color:#484746">${escape(footer)}</td></tr></table>
      </td></tr>
    </table>
    <!--[if mso]></td></tr></table><![endif]-->
  </td></tr></table>
</body>
</html>`;
}

/** @param {{email:string,name:string,first_name:string|null,business_name:string|null}} row
 * @param {string} [link]
 * @param {string} [assetBase]
 */
export function auditReadyEmail(row, link, assetBase = '') {
  const greeting = 'Hi ' + (row.first_name || row.name) + ',';
  const business = row.business_name;
  const intro = business ? 'We’ve completed our review for ' + business + '.' : 'We’ve completed our review of your website.';
  const preheader = business ? 'Our website review for ' + business + ' is ready to explore.' : 'Your interactive website review is ready to explore.';
  const html = renderPaperEmail({
    subject, service: 'Website audit', title: ['Your website', 'audit is ready.'], preheader,
    greeting, paragraphs: [intro, detail], features, action: {label: 'View the interactive', emphasis: 'audit', url: link}, note, footer,
  }, assetBase);
  const text = [
    subject, greeting, intro, detail,
    ...features.map(([, label, description]) => label + ' — ' + description),
    actionLabel + ': ' + (link || '[Private report link]'),
    note, 'Quack Studios', footer,
  ].join('\n\n');
  return {to: row.email, subject, html, text};
}
