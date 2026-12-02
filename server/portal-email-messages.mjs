import {renderPaperEmail} from './audit-ready-email.mjs';

/** @param {Parameters<typeof renderPaperEmail>[0]} message @param {string} [assetBase] */
export function paperEmail(message, assetBase) {
  const {subject, greeting, paragraphs, action, note, footer} = message;
  const text = [subject, greeting, ...paragraphs,
    action ? [action.label, action.emphasis].filter(Boolean).join(' ') + ': ' + (action.url || '[Private link]') : null,
    note, 'Quack Studios', footer].filter(Boolean).join('\n\n');
  return {subject, html:renderPaperEmail(message, assetBase), text};
}

/** @param {{email:string,name:string,first_name:string|null,business_name:string|null}} row
 * @param {string} [assetBase]
 */
export function auditAcknowledgement(row, assetBase) {
  const business = row.business_name;
  return {to:row.email, ...paperEmail({
    subject:'We received your website audit request',
    service:'Website audit',
    greeting:'Hi '+(row.first_name||row.name)+',',
    preheader:'We’ll be in touch when your interactive report is ready.',
    title:['We’ve received','your audit request.'],
    paragraphs:[business?'Thanks for sending through the website for '+business+'.':'Thanks for sending through your website.',
      'We’ll review the site and email you a private link when your interactive report is ready.'],
    note:'You can reply to this email if there’s anything else you’d like us to know.',
    footer:'You’re receiving this because you requested a website audit from Quack Studios.',
  },assetBase)};
}

/** @param {string} name @param {string} workspace @param {string} url @param {string} assetBase */
export function clientInvitation(name, workspace, url, assetBase) {
  return paperEmail({
    subject:'Your Quack Studios client portal is ready', service:'Client portal',
    preheader:'Your invitation to the '+workspace+' workspace.',
    title:['Your client','portal is ready.'], greeting:'Hi '+name+',',
    paragraphs:['You’ve been invited to the '+workspace+' workspace in Quack Portal. It’s where we share the work, reporting and support included in your website services.',
      'Choose a password to get started, or sign in with this email address if you already use Quack Portal.'],
    action:{label:'Activate my',emphasis:'portal',url},
    note:'This invitation expires in 72 hours. Contact Quack Studios if you need a new link.',
    footer:'Quack Portal · Quack Studios',
  },assetBase);
}
