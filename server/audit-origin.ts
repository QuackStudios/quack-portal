// Keep the public host limited to the standalone viewer and its dependencies.
const publicAssets = new Set([
  '/audit.css','/audit-serif.woff2','/audit-serif-italic.woff2',
  '/audit-share-entry.mjs','/audit-report.mjs','/audit-model.mjs','/audit-dom.mjs','/audit-metrics.mjs','/audit-pro.mjs'
]);
const selector = '[a-f0-9-]{36}';
const page = new RegExp('^/audit/shared/'+selector+'$');
const endpoint = new RegExp('^/api/audit-shares/'+selector+'(?:/(session|pro-request|images/(desktop|mobile|service|contact)))?$');
export const isShareSession = (path:string) => endpoint.test(path) && path.endsWith('/session');
export const isShareEnquiry = (path:string) => endpoint.test(path) && path.endsWith('/pro-request');
export const isPublicAuditPath = (path:string) => publicAssets.has(path) || page.test(path) || endpoint.test(path);
