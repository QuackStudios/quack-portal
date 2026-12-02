import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=new URL('../',import.meta.url);
const cli=fileURLToPath(new URL('node_modules/wrangler/bin/wrangler.js',root));
const id=/^[a-f0-9]{32}$/;
const required=['SUPABASE_ANON_KEY','INGESTION_MASTER_KEY','AUDIT_REQUEST_KEY','AUDIT_MAKE_KEY','AUDIT_INGEST_KEY',
  'AUDIT_RESEND_API_KEY','AUDIT_EMAIL_FROM','AUDIT_EMAIL_MODE','CRM_TOKEN_KEY','CRM_HIGHLEVEL_CREDENTIALS','AUDIT_CRM_ORG_ID'];
const dashboardManaged=/^(?:AUDIT_|CRM_|.*(?:_KEY|_TOKEN|_SECRET|_CREDENTIALS)$|INVITATION_FROM$)/;
async function readConfig(target) {
  const name='wrangler.'+target+'.jsonc';
  const file=new URL(name,root);
  const workersBuild=process.env.WORKERS_CI==='1';
  const secret='WRANGLER_'+target.toUpperCase()+'_CONFIG';
  const source=workersBuild?secret:name;
  const contents=workersBuild?process.env[secret]:await readFile(file,'utf8').catch(error=>{
    if(error.code==='ENOENT') throw new Error('Prepare '+name+' from its example.');
    throw error;
  });
  if(!contents?.trim()) throw new Error(source+' is empty or missing.');

  let settings;
  try {
    settings=JSON.parse(contents.trim());
  } catch {
    throw new Error(source+' must contain the complete Wrangler configuration as valid JSON.');
  }
  if(settings?.name!=='quack-portal-'+target) throw new Error(source+' must target quack-portal-'+target+'.');
  if(workersBuild) await writeFile(file,JSON.stringify(settings),{mode:0o600});
  return settings;
}

function wrangler(args,quiet=false) {
  const run=spawnSync(process.execPath,[cli,...args],{cwd:root,encoding:'utf8',windowsHide:true,
    stdio:quiet?'pipe':'inherit',env:{...process.env,WRANGLER_SEND_METRICS:'false'}});
  if(run.status!==0) throw new Error('Wrangler could not complete '+args.slice(0,2).join(' ')+'.');
  return run.stdout;
}
function hyperdriveProject(binding,configFile) {
  const output=wrangler(['hyperdrive','get',binding.id,'--config',configFile],true);
  const info=JSON.parse(output.slice(output.indexOf('{'),output.lastIndexOf('}')+1));
  const {host,user}=info.origin??{};
  if(info.origin?.database!=='postgres'||!/^quack_login(?:\.|$)/.test(user??'')||
    info.mtls?.sslmode!=='verify-full'||info.caching?.disabled!==true) {
    throw new Error('Hyperdrive must use the restricted database login, verify-full TLS and disabled caching.');
  }
  return /^db\.([a-z0-9]{20})\.supabase\.co$/.exec(host)?.[1]??
    (host?.endsWith('.pooler.supabase.com')?/\.([a-z0-9]{20})$/.exec(user)?.[1]:undefined);
}
export async function deployWorker(target,args) {
  try {
    if(!['staging','production'].includes(target)||args.some(arg=>!['--dry-run','--preflight'].includes(arg))||args.length>1) {
      throw new Error('Use staging or production with optional --dry-run or --preflight.');
    }
    const configFile='wrangler.'+target+'.jsonc';
    const settings=await readConfig(target);
    const production=target==='production';
    const binding=settings.hyperdrive?.[0];
    const origin=settings.vars?.PORTAL_ORIGIN??'';
    if(settings.main!=='cloudflare/worker.mjs'||
      settings.preview_urls!==false||!id.test(settings.account_id??'')||settings.hyperdrive?.length!==1||
      binding?.binding!=='QUACK_DB'||Object.keys(settings.vars??{}).some(key=>dashboardManaged.test(key))) {
      throw new Error('Worker target, bindings or dashboard-managed variables do not match the release configuration.');
    }
    if(!id.test(binding.id)) throw new Error('Set the '+target+' QUACK_DB Hyperdrive ID for its isolated Supabase project.');
    if(production) {
      const route=settings.routes?.[0];
      if(settings.workers_dev!==false||settings.route||settings.routes?.length!==1||route.custom_domain!==true||
        origin!=='https://portal.quackstudios.com.au'||route.pattern!=='portal.quackstudios.com.au') {
        throw new Error('Production requires its own custom HTTPS domain.');
      }
    } else if(!settings.workers_dev||settings.route||settings.routes?.length||
      !/^https:\/\/quack-portal-staging\.[a-z0-9-]+\.workers\.dev$/.test(origin)) {
      throw new Error('Staging requires its own workers.dev hostname.');
    }
    const dry=args.includes('--dry-run');
    if(!dry) {
      const staging=production?await readConfig('staging'):null;
      const workerProject=hyperdriveProject(binding,configFile);
      if(!workerProject) throw new Error('Worker Hyperdrive does not identify a matching Supabase project.');
      if(production) {
        const expected=/^https:\/\/([a-z0-9]{20})\.supabase\.co$/.exec(settings.vars?.SUPABASE_URL)?.[1];
        const stageProject=hyperdriveProject(staging.hyperdrive[0],'wrangler.staging.jsonc');
        if(!expected||workerProject!==expected||!stageProject||stageProject===workerProject||staging.hyperdrive[0].id===binding.id) {
          throw new Error('Production Hyperdrive and Supabase must match each other and be isolated from staging.');
        }
      }
      const names=new Set(JSON.parse(wrangler(['secret','list','--config',configFile],true)).map(item=>item.name));
      const expected=[...required,...(production?['AUDIT_INTAKE_ENABLED','AUDIT_MAKE_WAKE_URL','AUDIT_MAKE_WAKE_KEY','CRM_AUDIT_WRITE_MODE','CRM_AUDIT_WRITE_LOCATION',
        'CRM_AUDIT_WRITE_PIPELINE','CRM_AUDIT_HIGHLEVEL_TOKEN']:['SUPABASE_URL','AUDIT_EMAIL_TEST_ALLOWLIST']),...(settings.secrets?.required??[])];
      const missing=[...new Set(expected)].filter(name=>!names.has(name));
      if(missing.length) throw new Error('Missing Worker secrets: '+missing.join(', '));
      if(production&&['AUDIT_EMAIL_TEST_ALLOWLIST','CRM_AUDIT_TEST_TARGET','CRM_TEST_WRITE_ORG','CRM_TEST_WRITE_LOCATION'].some(name=>names.has(name))) {
        throw new Error('Production has staging-only bindings.');
      }
      console.log('Verified '+target+' Worker bindings.');
    }
    if(args.includes('--preflight')) return;
    if(!production) {
      wrangler(['deploy','--config',configFile,'--keep-vars',...(dry?['--dry-run']:[])]);
      return;
    }

    const upload=['versions','upload','--config',configFile,'--keep-vars'];
    if(dry) {
      wrangler([...upload,'--dry-run']);
      return;
    }
    const result=wrangler(upload,true);
    const version=/Worker Version ID:\s+([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\b/i.exec(result)?.[1];
    if(!version) throw new Error('The new Worker version could not be identified. No version was promoted.');
    wrangler(['versions','deploy',version+'@100%','--yes','--config',configFile]);
  } catch(error) {
    console.error(error instanceof SyntaxError?'Worker configuration or metadata could not be read.':error.message);
    process.exitCode=1;
  }
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  await deployWorker(process.argv[2],process.argv.slice(3));
}
