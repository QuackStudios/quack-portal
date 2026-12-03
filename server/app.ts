import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import Fastify, { LogController, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { ZodError } from 'zod';
import { sessions, supabaseIdentity, type IdentityProvider } from './auth.js';
import type { Config } from './config.js';
import { HttpError, transaction, type Database } from './core.js';
import { portalRoutes } from './portal.js';
import { ingestionRoutes } from './enquiries.js';
import { auditMachinePath, auditRoutes } from './audits.js';
import { auditWorkflowPath, auditWorkflowRoutes } from './audit-workflow.js';
import { isShareEnquiry, isShareSession } from './audit-origin.js';
import type { GoogleClient } from './google-provider.js';
import type { InsightInterpreter } from './insights.js';

const staticFiles = new Map<string, readonly [string,string]>([
  ['/', ['index.html','text/html; charset=utf-8']],
  ['/styles.css',['styles.css','text/css; charset=utf-8']],
  ['/mark.svg',['mark.svg','image/svg+xml']],
  ['/audit.css',['audit.css','text/css; charset=utf-8']],
  ['/audit-ready-paper.jpg',['audit-ready-paper.jpg','image/jpeg']],
  ...['findings','priorities','arrow'].map(name => ['/audit-ready-'+name+'.png',['audit-ready-'+name+'.png','image/png']] as const),
  ...['audit-serif','audit-serif-italic'].map(name => ['/'+name+'.woff2',[name+'.woff2','font/woff2']] as const),
  ...['app','api','charts','domain','screens','ui','audit-entry','audit-share-entry','audit-model','audit-dom','audit-report','audit-review','audit-editor','audit-fields','audit-pro','audit-metrics'].map(name => [
    '/'+name+'.mjs',[name+'.mjs','text/javascript; charset=utf-8']
  ] as const)
]);

type Platform = {
  clientKey?: (request: FastifyRequest) => string;
  readAsset?: (file: string) => Promise<Buffer>;
  log?: (level: 'info' | 'error', fields: Record<string,unknown>, message: string) => void;
  background?: (work:Promise<void>)=>void;
  pluginTimeout?: number;
};

export async function createApp(env:Config,pool:Database,provider:IdentityProvider=supabaseIdentity(env),google?:GoogleClient,interpreter?:InsightInterpreter,platform:Platform={}) {
  const app=Fastify({
    logger:env.NODE_ENV!=='test' && !platform.log,
    logController:new LogController({disableRequestLogging:true}),
    genReqId:()=>randomUUID(),
    requestIdHeader:false,
    requestTimeout:15_000,
    pluginTimeout:platform.pluginTimeout,
    trustProxy:env.TRUST_PROXY?.split(',').map(value=>value.trim()).filter(Boolean) ?? false,
    bodyLimit:32_000
  });
  const log=(request:FastifyRequest,level:'info'|'error',fields:Record<string,unknown>,message:string)=>{
    if (platform.log) platform.log(level,fields,message);
    else request.log[level](fields,message);
  };
  const imageOrigin=env.AUDIT_EMAIL_BRAND_IMAGE_URL?' '+new URL(env.AUDIT_EMAIL_BRAND_IMAGE_URL).origin:'';
  app.register(cookie);
  app.register(rateLimit,{ max:240,timeWindow:'1 minute',keyGenerator:platform.clientKey });
  app.addHook('onRequest',async (request,reply) => {
    const pathname=request.url.split('?')[0];
    reply.headers({
      'X-Content-Type-Options':'nosniff',
      'X-Frame-Options':'DENY',
      'Referrer-Policy':'no-referrer',
      'Content-Security-Policy':"default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:"+imageOrigin,
      'Permissions-Policy':'camera=(), microphone=(), geolocation=()',
      'Cache-Control':'no-store',
      'X-Request-ID':request.id
    });
    if (env.secure) reply.header('Strict-Transport-Security','max-age=31536000');
    if (!['GET','HEAD','OPTIONS'].includes(request.method) && !pathname.startsWith('/api/forms/') &&
      !(request.method==='POST' && (auditMachinePath.test(pathname)||auditWorkflowPath.test(pathname)))) {
      if (request.headers.origin!==env.PORTAL_ORIGIN && !((isShareSession(pathname) || isShareEnquiry(pathname)) && request.headers.origin===env.auditPublicOrigin)) {
        throw new HttpError(403,'origin_mismatch','Request origin is unavailable.');
      }
    }
  });
  app.addHook('onResponse',async (request,reply) => {
    log(request,'info',{ requestId:request.id,route:request.routeOptions.url,method:request.method,
      status:reply.statusCode,elapsedMs:Math.round(reply.elapsedTime) },'Request complete');
  });
  app.setErrorHandler((error,request,reply) => {
    const details=error as { statusCode?: number; name?: string; code?: string } | undefined;
    const status=error instanceof ZodError ? 400 : details?.statusCode && details.statusCode<500 ? details.statusCode : 500;
    const applicationError=error instanceof HttpError;
    if (status===500) log(request,'error',{ requestId:request.id,category:details?.name, code:details?.code },'Request failed');
    const code=applicationError ? error.code : status===400 ? 'invalid_input' : status===429 ? 'rate_limited' :
      status===413 ? 'body_too_large' : status===415 ? 'unsupported_media_type' : 'request_failed';
    const message=applicationError ? error.message : status===400 ? 'Check the submitted fields.' :
      status===429 ? 'Too many requests. Try again shortly.' : 'The request could not be completed.';
    return reply.code(applicationError ? error.statusCode : status).send({ error:{ code,message,requestId:request.id } });
  });
  app.setNotFoundHandler((request,reply)=>reply.code(404).send({
    error:{ code:'not_found',message:'The requested resource is unavailable.',requestId:request.id }
  }));
  app.register(async routes => {
    routes.get('/healthz',()=>({ status:'ok' }));
    routes.get('/readyz',async (_request,reply) => {
      try {
        await transaction(pool,db=>db.query(`select
          (select 1 from quack.organisations limit 1),
          (select 1 from quack.site_delivery_windows limit 1),
          (select 1 from quack.reporting_snapshots limit 1),
          (select 1 from quack.ai_runs limit 1),
          (select 1 from quack.agency_google_grant limit 1),
          (select archived_at from quack.organisations limit 1),
          (select onboarding_ready_at from quack.organisations limit 1),
          (select delivery_status from quack.invitations limit 1),
          (select id from quack.website_audit_snapshots limit 1),
          (select id from quack.website_audit_shares limit 1),
          (select id from quack.website_audit_workspace_links limit 1),
          (select org_id from quack.crm_connections limit 1),
          (select make_wake_state from quack.website_audit_requests limit 1),
          (select retry_at from quack.website_audit_mail limit 1),
          (select id from quack.website_audit_pro_requests limit 1),
          (select revision from quack.website_audit_review_history limit 1)`));
        return { status:'ready' };
      } catch {
        return reply.code(503).send({ status:'unavailable' });
      }
    });
    const session=sessions(env,provider,(request,failure)=>log(request,'info',{
      requestId:request.id,upstreamStatus:failure.status,category:failure.kind
    },'Password recovery email result'));
    session.routes(routes);
    portalRoutes(routes,{ pool,env,sessions:session,google,interpreter,
      reportInvitation:(request,result)=>log(request,result.code==='accepted'?'info':'error',
        {requestId:request.id,...result},'Invitation provider result') });
    ingestionRoutes(routes,{ pool,env,sessions:session });
    const assets=env.NODE_ENV==='development' ? '../../src/' : '../../dist/';
    const readAsset=(file:string)=>platform.readAsset?platform.readAsset(file):readFile(new URL(assets+file,import.meta.url));
    auditRoutes(routes,pool,env,session,readAsset);
    auditWorkflowRoutes(routes,pool,env,log,platform.background);
    for (const [route,[file,type]] of staticFiles) {
      routes.get(route,async (_request,reply) => reply.type(type).send(await readAsset(file)));
    }
    routes.get('/runtime.mjs',(_request,reply)=>reply.type('text/javascript; charset=utf-8').send('export const demoMode = false;'));
  });
  app.addHook('onClose',()=>pool.end());
  await app.ready();
  return app;
}
