import { randomBytes } from 'node:crypto';
import { writeFile, access } from 'node:fs/promises';
import { Client } from 'pg';
import { applyMigrations, failureCode } from './migrate.mjs';
import { SetupError, readLocalEnv, ownerSettings, checkRuntime, runtimeRole, localOrigin, verifyAuth } from './hosted-dev-config.mjs';
import { checkDatabase, provisionDevelopment, verifyAgencyIdentity } from './hosted-dev-db.mjs';

const envFile=new URL('../.env',import.meta.url);
const fresh=()=>randomBytes(32).toString('hex');
async function runtimeSettings(values,owner) {
  const url=new URL(owner.url);
  url.username=runtimeRole+(owner.sessionPooler?'.'+owner.ref:'');
  url.password=fresh();
  const settings={NODE_ENV:'development',HOST:'127.0.0.1',PORT:'4173',PORTAL_ORIGIN:localOrigin,
    QUACK_DEVELOPMENT_PROJECT_REF:owner.ref,DATABASE_URL:url.href,SUPABASE_URL:values.SUPABASE_URL,
    SUPABASE_ANON_KEY:values.SUPABASE_ANON_KEY,INGESTION_MASTER_KEY:fresh()};
  const content=Object.entries(settings).map(([key,value])=>key+'="'+value+'"').join('\n')+'\n';
  try {
    await writeFile(envFile,content,{flag:'wx',mode:0o600});
    return settings;
  } catch (error) {
    if (error.code!=='EEXIST') throw error;
    const current=await readLocalEnv('.env');
    try {
      const existing=checkRuntime(current);
      if (existing.host!==url.host || current.QUACK_DEVELOPMENT_PROJECT_REF!==owner.ref ||
          current.SUPABASE_ANON_KEY!==values.SUPABASE_ANON_KEY) throw new Error();
    } catch {
      throw new SetupError('The existing .env is not a matching generated development file. Move it somewhere safe before setting up this project.');
    }
    return current;
  }
}

let stage='read the requested command';
try {
  const command=process.argv[2];
  if (!['setup','check'].includes(command)) throw new SetupError('Use npm run dev:setup or npm run dev:check.');
  if (command==='setup') {
    stage='validate the operator settings';
    const values=await readLocalEnv('.env.supabase-dev');
    const owner=ownerSettings(values);
    await access(owner.url.searchParams.get('sslrootcert')).catch(()=>{throw new SetupError('QUACK_DEV_CA_FILE is not readable.');});
    await verifyAuth(values);
    const client=new Client({connectionString:owner.url.href,connectionTimeoutMillis:8000});
    try {
      stage='connect as the migration owner';
      await client.connect();
      stage='verify the agency Auth user';
      await verifyAgencyIdentity(client,owner.agencyId);
      const runtime=await runtimeSettings(values,owner);
      const dbUrl=checkRuntime(runtime);
      stage='apply the development migrations';
      await applyMigrations(client,file=>console.log('Applied '+file));
      stage='provision the database login and agency role';
      await provisionDevelopment(client,owner.agencyId,decodeURIComponent(dbUrl.password));
    } finally {
      await client.end();
    }
  }
  stage='check the runtime configuration and Supabase Auth';
  const settings=await readLocalEnv('.env');
  const url=checkRuntime(settings);
  await verifyAuth(settings);
  stage='check the restricted database login, schema and RLS';
  const runtime=new Client({connectionString:url.href,connectionTimeoutMillis:8000});
  try {
    await runtime.connect();
    await checkDatabase(runtime);
  } finally {
    await runtime.end();
  }
  console.log('Hosted development checks passed. Auth is reachable and the restricted PostgreSQL login and RLS are ready.');
} catch (error) {
  console.error(error instanceof SetupError?error.message:'Could not '+stage+failureCode(error.cause??error)+'.');
  process.exitCode=1;
}
