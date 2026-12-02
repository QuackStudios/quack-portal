const paths = {
  overview:'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  analytics:'<path d="M3 3v18h18M7 15l4-4 4 2 5-6"/>', inbox:'<path d="M4 5h16l2 9v5H2v-5zM2 14h6l2 2h4l2-2h6"/>',
  spark:'<path d="M12 2l2.7 7.3L22 12l-7.3 2.7L12 22l-2.7-7.3L2 12l7.3-2.7L12 2z"/>',
  brief:'<rect x="3" y="7" width="18" height="14" rx="2"/><path d="M8 7V4h8v3M3 13h18m-11 0v2h4v-2"/>',
  layers:'<path d="m12 3 9 5-9 5-9-5 9-5zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
  settings:'<circle cx="12" cy="12" r="3"/><path d="m10 3-1 3-3 1-3 1v3l2 2v3l2 2h3l2 3h3l1-3 3-1 2-2v-3l-3-2v-3l-2-2h-3l-1-2z"/>',
  shield:'<path d="m12 3 8 3v6c0 4-4 7-8 9-4-2-8-5-8-9V6z"/><path d="m9 12 2 2 4-4"/>',
  chevron:'<path d="m9 18 6-6-6-6"/>', down:'<path d="m6 9 6 6 6-6"/>', switch:'<path d="m9 8 3-3 3 3m-6 8 3 3 3-3"/>',
  sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
  moon:'<path d="M20.8 14a9 9 0 0 1-10.8-10.8A9 9 0 1 0 20.8 14z"/>', calendar:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18"/>',
  download:'<path d="M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5"/>',
  trend:'<path d="m3 17 6-6 4 4 7-9m-5 0h5v5"/>',
  info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  globe:'<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  cursor:'<path d="m4 4 15 7-7 2-2 7z"/>', target:'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  menu:'<path d="M4 6h16M4 12h16M4 18h16"/>', close:'<path d="m6 6 12 12M6 18 18 6"/>',
  search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>', plus:'<path d="M12 5v14M5 12h14"/>',
  bolt:'<path d="m13 2-9 12h7l-1 8 10-12h-8z"/>', check:'<path d="m5 12 4 4 10-10"/>',
  card:'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18m-14 5h3"/>',
  link:'<path d="m10 13 4-4m-5 6-2 2a3.5 3.5 0 0 1-5-5l4-4a3.5 3.5 0 0 1 5 0m2 3 2-2a3.5 3.5 0 0 1 5 5l-4 4a3.5 3.5 0 0 1-5 0" transform="translate(1 -1)"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', sliders:'<path d="M4 7h16M4 17h16M8 4v6m8 4v6"/>',
  help:'<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 5 2c-1.5 1-2 1-2 3m0 3h.01"/>',
  box:'<path d="m12 3 9 5v8l-9 5-9-5V8zm0 18v-9m-9-4 9 4 9-4M7.5 5.5l9 4.5"/>',
  building:'<path d="M4 21V7h8v14m0-18h8v18M2 21h20M7 11h2m-2 4h2m6-8h2m-2 4h2m-2 4h2"/>',
  home:'<path d="m3 10 9-7 9 7M5 9v12h5v-6h4v6h5V9"/>',
  message:'<path d="M21 12a7 7 0 0 1-7 7H7l-4 2v-7a9 9 0 0 1 9-9h2a7 7 0 0 1 7 7Z"/>',
  mail:'<rect x="2.5" y="4.5" width="19" height="15" rx="2"/><path d="m3 6 9 7 9-7"/>',
  bars:'<path d="M4 21v-7m4 7V9m4 12V5m4 16V3m4 18V8"/>',
  award:'<circle cx="12" cy="8" r="5"/><path d="m8 12-3 9 7-3 7 3-3-9"/>',
  percent:'<path d="m5 19 14-14"/><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/>',
  funnel:'<path d="M3 4h18l-7 8v7l-4 2v-9Z"/>',
  activity:'<path d="M2 13h5l3-8 4 15 3-7h5"/>',
  user:'<circle cx="12" cy="8" r="3.5"/><path d="M4 21v-2a6 6 0 0 1 6-5h4a6 6 0 0 1 6 5v2"/>',
  logout:'<path d="M10 4H5v16h5m4-4 4-4-4-4m4 4H9"/>',
  bell:'<path d="M6 9a6 6 0 0 1 12 0c0 5 2 6 2 8H4c0-2 2-3 2-8m4 11a2 2 0 0 0 4 0"/>',
  arrow:'<path d="M4 12h15m-6-6 6 6-6 6"/>',
};
export const icon = (name, size = 18) => '<svg aria-hidden="true" width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">' + (paths[name] || paths.info) + '</svg>';
export const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
export const num = number => new Intl.NumberFormat('en-AU').format(number);
export const percent = (number, fraction = 1) => new Intl.NumberFormat('en-AU', {style:'percent',minimumFractionDigits:fraction,maximumFractionDigits:fraction}).format(number);
export const money = number => new Intl.NumberFormat('en-AU',{style:'currency',currency:'AUD',maximumFractionDigits:2}).format(number);
export const select = (options, value) => options.map(option => {
  const [key, label] = Array.isArray(option) ? option : [option, option];
  return '<option value="' + escape(key) + '"' + (String(key) === String(value) ? ' selected' : '') + '>' + escape(label) + '</option>';
}).join('');
export const badge = (label, tone = 'muted') => '<span class="badge ' + tone + '">' + escape(label) + '</span>';
export const gradeBadge = label => badge(label, {'High Potential':'green','Medium Potential':'blue','Needs Information':'amber','Likely Spam':'red'}[label]);
export const statusBadge = label => badge(label, {'New':'blue','Won':'green','Qualified':'green','Spam':'red','In progress':'blue','Completed':'green','Submitted':'blue','Resolved':'green'}[label]);
export const button = (label, action, symbol, primary = false) => '<button class="button' + (primary ? ' primary' : '') + '" data-action="' + escape(action) + '">' + (symbol ? icon(symbol,16) : '') + escape(label) + '</button>';
export const panelHeading = (title, subtitle = '', control = '', symbol = '') => '<div class="panel-heading"><div class="panel-heading-label">' +
  (symbol ? '<span class="panel-symbol">' + icon(symbol,20) + '</span>' : '') + '<div><h2>' + escape(title) + '</h2>' +
  (subtitle ? '<p>' + escape(subtitle) + '</p>' : '') + '</div></div>' + control + '</div>';
export const empty = (title, detail, symbol = 'inbox') => '<div class="empty"><div class="tile-icon">' + icon(symbol,21) + '</div><h3>' + escape(title) + '</h3><p>' + escape(detail) + '</p></div>';
