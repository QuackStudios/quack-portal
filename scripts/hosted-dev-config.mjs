import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';

const projectRefPattern=/^[a-z0-9]{20}$/;
const uuidPattern=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const publishedKeyPattern=/^sb_publishable_[A-Za-z0-9_-]+$/;
export const runtimeRole='quack_login';
export const localOrigin='http://127.0.0.1:4173';

export class SetupError extends Error {}
export async function readLocalEnv(name) {
  try { return parseEnv(await readFile(new URL('../'+name,import.meta.url),'utf8')); }
  catch { throw new SetupError('Create and configure '+name+' using the hosted development guide.'); }
}

export function checkProject(values) {
  const ref=values.QUACK_DEVELOPMENT_PROJECT_REF;
  if (!projectRefPattern.test(ref??'')) throw new SetupError('Set QUACK_DEVELOPMENT_PROJECT_REF to the separate hosted development project reference.');
  if (values.SUPABASE_URL!=='https://'+ref+'.supabase.co') throw new SetupError('SUPABASE_URL must match QUACK_DEVELOPMENT_PROJECT_REF.');
  if (!publishedKeyPattern.test(values.SUPABASE_ANON_KEY??'')) throw new SetupError('Set SUPABASE_ANON_KEY to the development project publishable key.');
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0') throw new SetupError('Enable TLS certificate verification before continuing.');
  return ref;
}

export function databaseEndpoint(value,ref,role,label) {
  let url;
  try { url=new URL(value); decodeURIComponent(url.password); }
  catch { throw new SetupError(label+' must be a valid PostgreSQL URI with a URL-encoded password.'); }
  const direct=url.hostname==='db.'+ref+'.supabase.co' && url.username===role;
  const sessionPooler=/^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname) && url.username===role+'.'+ref;
  if (!['postgres:','postgresql:'].includes(url.protocol) || !url.password || url.pathname!=='/postgres' ||
      url.port!=='5432' || url.hash || !(direct || sessionPooler)) {
    throw new SetupError(label+' must use the matching project, expected database role and direct or session pooler port 5432.');
  }
  return {url,sessionPooler};
}

export function ownerSettings(values) {
  const ref=checkProject(values);
  const {url,sessionPooler}=databaseEndpoint(values.MIGRATION_DATABASE_URL,ref,'postgres','MIGRATION_DATABASE_URL');
  if (!uuidPattern.test(values.QUACK_DEV_AGENCY_USER_ID??'')) throw new SetupError('Set QUACK_DEV_AGENCY_USER_ID to the confirmed agency Auth user UUID.');
  if (!values.QUACK_DEV_CA_FILE) throw new SetupError('Set QUACK_DEV_CA_FILE to the downloaded Supabase root certificate.');
  const ca=values.QUACK_DEV_CA_FILE.replaceAll('\\','/');
  url.search=new URLSearchParams({sslmode:'verify-full',sslrootcert:ca}).toString();
  return {ref,url,sessionPooler,agencyId:values.QUACK_DEV_AGENCY_USER_ID};
}

export function checkRuntime(values) {
  const ref=checkProject(values);
  if (values.NODE_ENV!=='development' || values.HOST!=='127.0.0.1' || values.PORTAL_ORIGIN!==localOrigin ||
      values.PORT!=='4173' || values.MIGRATION_DATABASE_URL || !/^[a-f0-9]{64}$/i.test(values.INGESTION_MASTER_KEY??'')) {
    throw new SetupError('The runtime .env must be a dedicated loopback development configuration with a valid ingestion key.');
  }
  const {url}=databaseEndpoint(values.DATABASE_URL,ref,runtimeRole,'DATABASE_URL');
  const params=url.searchParams;
  if (params.size!==2 || params.get('sslmode')!=='verify-full' || !params.get('sslrootcert')) {
    throw new SetupError('DATABASE_URL must use verify-full TLS and the Supabase root certificate.');
  }
  return url;
}

export function checkSmokeTarget(runtime,primary,smoke) {
  const url=checkRuntime(runtime);
  if (runtime.QUACK_DEVELOPMENT_PROJECT_REF===checkProject(primary) ||
      smoke.QUACK_DEV_SMOKE_PROJECT_REF!==runtime.QUACK_DEVELOPMENT_PROJECT_REF) {
    throw new SetupError('Hosted smoke tests require a separately configured fixture project and its explicit project reference.');
  }
  return url;
}

export async function verifyAuth(values) {
  const response=await fetch(values.SUPABASE_URL+'/auth/v1/health',{
    headers:{apikey:values.SUPABASE_ANON_KEY},signal:AbortSignal.timeout(8000),redirect:'error'
  }).catch(()=>null);
  if (!response?.ok) throw new SetupError('Supabase Auth health check failed'+(response?' (HTTP '+response.status+')':'')+'. Check the project URL and publishable key.');
}
