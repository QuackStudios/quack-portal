import {auditReadyEmail} from '../server/audit-ready-email.mjs';
import {auditAcknowledgement, clientInvitation, paperEmail} from '../server/portal-email-messages.mjs';

const previewAssets='../../src/';
export const authAssetOrigins={
  staging:'https://quack-portal-staging.andrew-94e.workers.dev',
  production:'https://portal.quackstudios.com.au',
};

export function auditEmail(row, kind, link) {
  return kind==='report'?auditReadyEmail(row,link,previewAssets):auditAcknowledgement(row,previewAssets);
}

export {clientInvitation};

export const authActions = {
  invite:'{{ .SiteURL }}#auth=type=invite&token_hash={{ .TokenHash }}',
  recovery:'{{ .RedirectTo }}#auth=type=recovery&token_hash={{ .TokenHash }}',
  confirmation:'{{ .ConfirmationURL }}',
};

export function authEmail(kind, link=authActions[kind], assetBase=previewAssets) {
  const messages={
    invite:{subject:'Your Quack Portal invitation',service:'Account setup',preheader:'Set a password to accept your invitation.',
      title:['You’re invited','to Quack Portal.'],paragraphs:['Set a password to accept your invitation and access your Quack Portal account.'],
      action:{label:'Set your',emphasis:'password',url:link},note:'If you weren’t expecting an invitation, you can ignore this email.'},
    recovery:{subject:'Reset your Quack Portal password',service:'Account security',preheader:'Use your private link to choose a new password.',
      title:['Reset your','password.'],paragraphs:['We received a request to reset your Quack Portal password. Use this secure link to choose a new one.'],
      action:{label:'Reset your',emphasis:'password',url:link},note:'If you didn’t request this, you can ignore this email. Your password will stay the same.'},
    confirmation:{subject:'Confirm your Quack Portal email',service:'Account security',preheader:'Verify the email address for your Quack Portal account.',
      title:['Confirm your','email address.'],paragraphs:['Confirm this email address to finish setting up your Quack Portal account.'],
      action:{label:'Confirm your',emphasis:'email',url:link},note:'If you didn’t request this, you can ignore this email.'},
  };
  if(!messages[kind]) throw new Error('Unknown account template.');
  return paperEmail({...messages[kind],footer:'Quack Portal · Quack Studios'},assetBase);
}
