import { httpServerHandler } from 'cloudflare:node';
import { env as bindings, waitUntil } from 'cloudflare:workers';
import { Client } from 'pg';
import { z } from 'zod';
import { createApp } from '../build/server/app.js';
import { config } from '../build/server/config.js';
import { isPublicAuditPath } from '../build/server/audit-origin.js';
import { runGoogleSchedule } from '../build/server/google-schedule.js';
import { recoverAuditMail } from '../build/server/audit-mail.js';
import { recoverAuditMakeWakes, runAuditCrm } from '../build/server/audit-workflow.js';

z.config({ jitless: true });

async function start(bindings) {
  const env = config({ ...bindings, NODE_ENV: 'production', DATABASE_URL: 'hyperdrive:QUACK_DB' });
  const database = {
    async connect() {
      const client = new Client({ connectionString: bindings.QUACK_DB.connectionString, connectionTimeoutMillis: 5000 });
      try {
        await client.connect();
      } catch (error) {
        await client.end().catch(() => {});
        throw error;
      }
      return {
        query: client.query.bind(client),
        release: () => client.end().catch(() => {})
      };
    },
    async end() {}
  };
  const app = await createApp(env, database, undefined, undefined, undefined, {
    clientKey: request => request.headers['cf-connecting-ip'] || 'missing-cloudflare-ip',
    log: (level, fields, message) => console[level](message, fields),
    background: waitUntil,
    // Workerd bounds module startup. Fastify compiles trusted route definitions
    // during that phase, when Workerd permits code generation but not timers.
    pluginTimeout: 0,
    async readAsset(file) {
      const asset = await bindings.ASSETS.fetch(new URL('/' + file, env.PORTAL_ORIGIN));
      if (!asset.ok) throw new Error('Portal asset unavailable');
      return Buffer.from(await asset.arrayBuffer());
    }
  });
  return {http:httpServerHandler(app.server),env,database};
}

const {http,env,database} = await start(bindings);

export default {
  async scheduled(event) {
    const tasks=[
      ['Google scheduled reporting',runGoogleSchedule(env,database)],
      ['Audit email recovery',recoverAuditMail(database,env)],
      ['Audit Make wake recovery',recoverAuditMakeWakes(database,env)],
      ['Audit CRM processing',runAuditCrm(database,env)]
    ];
    const results=await Promise.allSettled(tasks.map(([,task])=>task));
    for (const [index,result] of results.entries()) {
      const label=tasks[index][0];
      if (result.status==='rejected') {
        console.error(label+' failed',{name:result.reason?.name,code:result.reason?.code});
      } else {
        const outcome=result.value.status??result.value.state;
        if (outcome!=='idle'&&outcome!=='disabled') {
          const {errorCode,providerStatus,providerErrorCode,providerId,auditId,upstream}=result.value;
          console.log(label,index===0?result.value:{outcome,errorCode,providerStatus,providerErrorCode,providerId,auditId,upstream});
        }
      }
    }
    if (results.some(result=>result.status==='rejected')) throw new Error('One or more scheduled jobs failed.');
  },
  async fetch(request, bindings, context) {
    const { origin, pathname } = new URL(request.url);
    if (origin !== env.PORTAL_ORIGIN && !(origin === env.auditPublicOrigin && isPublicAuditPath(pathname))) {
      return new Response('Portal unavailable', { status: 421, headers: { 'Cache-Control': 'no-store' } });
    }
    try {
      const ip = request.headers.get('cf-connecting-ip') || 'missing-cloudflare-ip';
      const limiter = pathname.startsWith('/api/auth/') || pathname.startsWith('/api/invitations/') ||
        /^\/api\/orgs\/[^/]+\/invitations(?:\/|$)/.test(pathname) ? bindings.AUTH_LIMIT :
        pathname.startsWith('/api/forms/') || pathname.startsWith('/api/audit-shares/') ||
        pathname.startsWith('/api/audit-workflow/') || /\/audit-ingest\//.test(pathname) ? bindings.FORM_LIMIT : undefined;
      if (limiter && !(await limiter.limit({ key: ip })).success) {
        return Response.json({ error: { code: 'rate_limited', message: 'Too many requests. Try again shortly.' } },
          { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': '60' } });
      }
      return await http.fetch(request, bindings, context);
    } catch (error) {
      console.error('Portal Worker request failed', { name: error?.name, code: error?.code });
      return new Response('Portal unavailable', { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }
  }
};
