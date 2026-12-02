import { z } from 'zod';

const stagingOrigin='https://quack-portal-staging.andrew-94e.workers.dev';
const crmId=z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const crmAuditTestTarget=z.strictObject({auditRequestId:z.uuid(),email:z.email().max(254),
  phone:z.string().regex(/^\+?[\d ().-]{7,35}$/).refine(value=>value===value.trim()&&value.replace(/\D/g,'').length>=7),
  locationId:crmId,pipelineId:crmId,requestedStageId:crmId,sentStageId:crmId,preparationStageId:crmId.optional()});

const environment = z.object({
  DATABASE_URL: z.string().min(1),
  SUPABASE_URL: z.url({ protocol: /^https?$/ }),
  SUPABASE_ANON_KEY: z.string().min(1),
  SUPABASE_AUTH_ADMIN_KEY: z.string().trim().optional(),
  RESEND_API_KEY: z.string().trim().optional(),
  INVITATION_FROM: z.string().trim().optional(),
  PORTAL_ORIGIN: z.url({ protocol: /^https?$/ }),
  AUDIT_PUBLIC_ORIGIN: z.url({protocol:/^https$/}).optional(),
  AUDIT_INGEST_KEY: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
  CRM_TOKEN_KEY: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
  CRM_HIGHLEVEL_CREDENTIALS: z.string().optional(),
  CRM_TEST_WRITE_ORG: z.uuid().optional(),
  CRM_TEST_WRITE_LOCATION: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/).optional(),
  CRM_AUDIT_WRITE_MODE: z.enum(['disabled','staging-test','live']).default('disabled'),
  CRM_AUDIT_TEST_TARGET: z.string().optional(),
  CRM_AUDIT_WRITE_LOCATION: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/).optional(),
  CRM_AUDIT_WRITE_PIPELINE: crmId.optional(),
  CRM_AUDIT_HIGHLEVEL_TOKEN: z.string().regex(/^[\x21-\x7e]{12,4096}$/).optional(),
  AUDIT_REQUEST_KEY: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
  AUDIT_INTAKE_ENABLED: z.enum(['true','false']).optional(),
  AUDIT_EVIDENCE_MODE: z.enum(['paused','owned']).default('paused'),
  AUDIT_CONTROLLED_TEST_EMAIL: z.string().trim().pipe(z.email()).transform(value=>value.toLowerCase()).optional(),
  AUDIT_MAKE_KEY: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
  AUDIT_CRM_ORG_ID: z.uuid().optional(),
  AUDIT_EMAIL_MODE: z.enum(['disabled','simulate','staging-test','live']).default('disabled'),
  AUDIT_RESEND_API_KEY: z.string().trim().optional(),
  AUDIT_EMAIL_FROM: z.email().optional(),
  AUDIT_EMAIL_REPLY_TO: z.string().trim().pipe(z.email()).optional(),
  AUDIT_EMAIL_BRAND_IMAGE_URL: z.url({protocol:/^https$/}).refine(value=>{
    const url=new URL(value);
    return !url.username&&!url.password&&!url.search&&!url.hash;
  }).optional(),
  AUDIT_EMAIL_TEST_ALLOWLIST: z.string().optional(),
  AUDIT_MAKE_WAKE_URL: z.url({protocol:/^https$/}).optional(),
  AUDIT_MAKE_WAKE_KEY: z.string().min(16).max(512).optional(),
  INGESTION_MASTER_KEY: z.string().regex(/^[a-fA-F0-9]{64}$/),
  GOOGLE_CLIENT_ID:z.string().min(1).optional(),
  GOOGLE_CLIENT_SECRET:z.string().min(1).optional(),
  GOOGLE_AGENCY_CLIENT_ID:z.string().min(1).optional(),
  GOOGLE_AGENCY_CLIENT_SECRET:z.string().min(1).optional(),
  GOOGLE_TOKEN_KEY:z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(4173),
  HOST: z.string().default('127.0.0.1'),
  TRUST_PROXY:z.string().min(1).optional(),
  GOOGLE_SYNC_ORGS:z.string().optional(),
  GOOGLE_GA4_SYNC_MINUTES:z.coerce.number().int().min(30).max(1440).default(120),
  GOOGLE_GSC_SYNC_MINUTES:z.coerce.number().int().min(120).max(2880).default(1440),
  GOOGLE_REALTIME_ENABLED:z.enum(['true','false']).default('false'),
  OPENAI_API_KEY:z.string().min(1).optional(),
  OPENAI_MODEL:z.string().min(1).optional(),
  AI_ORG_DAILY_LIMIT:z.coerce.number().int().min(1).max(30).default(5),
  NODE_ENV: z.enum(['development','test','production']).default('development')
});
export function config(input = process.env) {
  const parsed = environment.safeParse(input);
  if (!parsed.success) throw new Error('Check environment variables: ' + parsed.error.issues.map(issue => issue.path.join('.')).join(', '));
  const env = parsed.data;
  const origin = new URL(env.PORTAL_ORIGIN);
  const provider = new URL(env.SUPABASE_URL);
  if (origin.origin !== env.PORTAL_ORIGIN || provider.username || provider.password || provider.origin !== env.SUPABASE_URL) {
    throw new Error('PORTAL_ORIGIN and SUPABASE_URL must be bare origins.');
  }
  const local = ['127.0.0.1','localhost','[::1]'];
  if ([origin, provider].some(url => url.protocol !== 'https:' && (env.NODE_ENV === 'production' || !local.includes(url.hostname)))) {
    throw new Error('HTTPS is required outside local development.');
  }
  function googleSettings(id?:string,secret?:string) {
    if (!id && !secret) return undefined;
    if (!id || !secret || !env.GOOGLE_TOKEN_KEY) throw new Error('Check environment variables: Google configuration is incomplete.');
    return {id,secret,key:env.GOOGLE_TOKEN_KEY};
  }
  const google=googleSettings(env.GOOGLE_CLIENT_ID,env.GOOGLE_CLIENT_SECRET);
  const agencyGoogle=googleSettings(env.GOOGLE_AGENCY_CLIENT_ID,env.GOOGLE_AGENCY_CLIENT_SECRET);
  if (google && agencyGoogle && google.id.split('-')[0]===agencyGoogle.id.split('-')[0]) {
    throw new Error('Check environment variables: agency and client Google OAuth require separate Cloud projects.');
  }
  if (Boolean(env.OPENAI_API_KEY)!==Boolean(env.OPENAI_MODEL)) throw new Error('Check environment variables: model configuration is incomplete.');
  const ai=env.OPENAI_API_KEY?{key:env.OPENAI_API_KEY,model:env.OPENAI_MODEL!,dailyLimit:env.AI_ORG_DAILY_LIMIT}:undefined;
  const sender=z.email().safeParse(env.INVITATION_FROM);
  const invitationEmail=env.SUPABASE_AUTH_ADMIN_KEY&&env.RESEND_API_KEY&&sender.success
    ? {key:env.RESEND_API_KEY,from:sender.data} : undefined;
  const invitationEmailIssue=invitationEmail?undefined:env.INVITATION_FROM&&!sender.success?'invalid_sender':'missing_configuration';
  const auditPublicOrigin = env.AUDIT_PUBLIC_ORIGIN ?? env.PORTAL_ORIGIN;
  if (new URL(auditPublicOrigin).origin !== auditPublicOrigin) throw new Error('AUDIT_PUBLIC_ORIGIN must be a bare HTTPS origin.');
  const liveOrigin=(url:URL)=>url.protocol==='https:'&&/\.[a-z]{2,}$/i.test(url.hostname)&&
    !url.hostname.endsWith('.workers.dev')&&!url.hostname.split('.').some(label=>
      /^(staging|dev|test|preview|sandbox|localhost)|[-_](staging|dev|test|preview|sandbox)(?:[-_0-9]|$)/.test(label));
  const productionPortal=env.NODE_ENV==='production'&&liveOrigin(origin);
  const liveAuditHost=productionPortal&&liveOrigin(new URL(auditPublicOrigin));
  const auditIntakeEnabled=env.AUDIT_INTAKE_ENABLED?env.AUDIT_INTAKE_ENABLED==='true':!productionPortal;
  if(env.AUDIT_CONTROLLED_TEST_EMAIL&&(origin.origin!=='https://portal.quackstudios.com.au'||!productionPortal||auditIntakeEnabled||
    env.AUDIT_EMAIL_MODE!=='disabled'||env.CRM_AUDIT_WRITE_MODE!=='disabled'||!liveAuditHost||!env.AUDIT_RESEND_API_KEY||!env.AUDIT_EMAIL_FROM||
    !env.AUDIT_MAKE_KEY||!env.AUDIT_MAKE_WAKE_URL||!env.AUDIT_MAKE_WAKE_KEY||!env.AUDIT_INGEST_KEY)) {
    throw new Error('Controlled audit intake requires closed public intake, disabled global email and CRM modes, and production Make and sender bindings.');
  }
  if(productionPortal&&auditIntakeEnabled) {
    const machineKeys=[env.AUDIT_REQUEST_KEY,env.AUDIT_MAKE_KEY,env.AUDIT_INGEST_KEY];
    if(!liveAuditHost||machineKeys.some(key=>!key)||new Set(machineKeys.map(key=>key?.toLowerCase())).size!==3||
      !env.AUDIT_MAKE_WAKE_URL||!env.AUDIT_MAKE_WAKE_KEY||env.AUDIT_EMAIL_MODE!=='live'||env.CRM_AUDIT_WRITE_MODE==='staging-test') {
      throw new Error('Opening production audit intake requires separate machine credentials, Make wake-up and live audit email.');
    }
  }
  if(env.AUDIT_EMAIL_MODE==='live'&&(!liveAuditHost||!env.AUDIT_RESEND_API_KEY||!env.AUDIT_EMAIL_FROM)) {
    throw new Error('Live audit mail requires an authorised production origin, audit Resend key and verified sender configuration.');
  }
  const auditEmailTestAllowlist=new Set<string>();
  if(env.AUDIT_EMAIL_MODE==='staging-test') {
    const recipients=z.array(z.email().max(254)).nonempty().safeParse(
      env.AUDIT_EMAIL_TEST_ALLOWLIST?.split(',').map(email=>email.trim().toLowerCase()));
    if(env.NODE_ENV!=='production'||origin.origin!==stagingOrigin||auditPublicOrigin!==stagingOrigin||
      !env.AUDIT_RESEND_API_KEY||!env.AUDIT_EMAIL_FROM||!recipients.success) {
      throw new Error('Staging audit mail requires the staging origins, sender, audit Resend key and valid test allowlist.');
    }
    for(const email of recipients.data) auditEmailTestAllowlist.add(email);
  }
  if(env.CRM_AUDIT_WRITE_MODE==='live'&&(!liveAuditHost||!env.AUDIT_CRM_ORG_ID||!env.CRM_AUDIT_WRITE_LOCATION||
    !env.CRM_AUDIT_WRITE_PIPELINE||!env.CRM_AUDIT_HIGHLEVEL_TOKEN||env.CRM_TEST_WRITE_ORG||env.CRM_TEST_WRITE_LOCATION)) {
    throw new Error('Live audit CRM requires an authorised host, workspace, location, pipeline and dedicated credential.');
  }
  let crmAuditTest: z.infer<typeof crmAuditTestTarget>|undefined;
  if(env.CRM_AUDIT_TEST_TARGET!==undefined) {
    try { crmAuditTest=crmAuditTestTarget.parse(JSON.parse(env.CRM_AUDIT_TEST_TARGET)); }
    catch { throw new Error('Check CRM_AUDIT_TEST_TARGET format.'); }
    crmAuditTest.email=crmAuditTest.email.toLowerCase();
    crmAuditTest.auditRequestId=crmAuditTest.auditRequestId.toLowerCase();
    const stages=[crmAuditTest.requestedStageId,crmAuditTest.sentStageId,crmAuditTest.preparationStageId].filter(Boolean);
    if(env.NODE_ENV!=='production'||origin.origin!==stagingOrigin||auditPublicOrigin!==stagingOrigin||
      new Set(stages).size!==stages.length||env.CRM_AUDIT_WRITE_MODE==='live'||env.CRM_TEST_WRITE_ORG||env.CRM_TEST_WRITE_LOCATION) {
      throw new Error('The CRM audit test target requires the staging origins and distinct stage IDs.');
    }
  }
  if(env.CRM_AUDIT_WRITE_MODE==='staging-test'&&(!crmAuditTest||!env.AUDIT_CRM_ORG_ID||!env.CRM_AUDIT_HIGHLEVEL_TOKEN)) {
    throw new Error('Staging CRM audit writes require a test target, workspace and dedicated credential.');
  }
  if(env.AUDIT_MAKE_WAKE_URL) {
    const webhook=new URL(env.AUDIT_MAKE_WAKE_URL);
    if(!/^hook\.[a-z0-9-]+\.make\.com$/.test(webhook.hostname)||webhook.username||webhook.password||webhook.port||
      webhook.search||webhook.hash||!/^\/[a-zA-Z0-9_-]+$/.test(webhook.pathname)||!env.AUDIT_MAKE_WAKE_KEY) {
      throw new Error('Configure a protected Make webhook and its API key.');
    }
  }
  let crmCredentials:Record<string,string>={};
  if(env.CRM_HIGHLEVEL_CREDENTIALS) {
    try {
      crmCredentials=z.record(z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),z.string().trim().min(12).max(4096)
        .regex(/^[\x21-\x7e]+$/)).parse(JSON.parse(env.CRM_HIGHLEVEL_CREDENTIALS));
    } catch { throw new Error('Check CRM_HIGHLEVEL_CREDENTIALS format.'); }
  }
  if((crmAuditTest||env.CRM_AUDIT_WRITE_MODE==='live')&&env.CRM_AUDIT_HIGHLEVEL_TOKEN&&Object.values(crmCredentials).includes(env.CRM_AUDIT_HIGHLEVEL_TOKEN)) {
    throw new Error('Use a separate private integration token for audit CRM writes.');
  }
  return { ...env, auditPublicOrigin, auditProductionHost:productionPortal, auditIntakeEnabled, auditEmailTestAllowlist, secure: origin.protocol === 'https:',
    google,agencyGoogle,ai,invitationEmail,invitationEmailIssue,crmCredentials,crmAuditTest };
}
export type Config = ReturnType<typeof config>;
