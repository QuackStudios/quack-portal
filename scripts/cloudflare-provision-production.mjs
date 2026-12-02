import {spawnSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {parseEnv} from 'node:util';
import {fileURLToPath} from 'node:url';

const root=new URL('../',import.meta.url);
const cli=fileURLToPath(new URL('node_modules/wrangler/bin/wrangler.js',root));
const config='wrangler.production.jsonc';
const optional=['AUDIT_EMAIL_REPLY_TO','AUDIT_EMAIL_BRAND_IMAGE_URL','GOOGLE_AGENCY_CLIENT_ID',
  'GOOGLE_AGENCY_CLIENT_SECRET','GOOGLE_CLIENT_ID','GOOGLE_CLIENT_SECRET','GOOGLE_TOKEN_KEY','OPENAI_API_KEY','OPENAI_MODEL'];
const switches={AUDIT_INTAKE_ENABLED:'false',AUDIT_EMAIL_MODE:'disabled',CRM_AUDIT_WRITE_MODE:'disabled'};

async function readProvisioningInput(file) {
  if(file!=='-') return readFile(file,'utf8');
  process.stdin.setEncoding('utf8');
  let input='';
  for await(const chunk of process.stdin) input+=chunk;
  return input;
}

function wrangler(args,input) {
  const result=spawnSync(process.execPath,[cli,'secret',...args,'--config',config],{cwd:root,encoding:'utf8',input,
    windowsHide:true,env:{...process.env,WRANGLER_SEND_METRICS:'false'}});
  if(result.status!==0) throw new Error('Cloudflare rejected the production secret operation. Check Worker access and configuration.');
  return result.stdout;
}

try {
  const [operation,file]=process.argv.slice(2);
  if(process.argv.length>4||!(operation==='--check'&&!file||operation==='--apply'&&file)) {
    throw new Error('Use --check or --apply <private dotenv file or ->.');
  }
  const settings=JSON.parse(await readFile(new URL(config,root),'utf8'));
  if(settings.name!=='quack-portal-production'||!(/^[a-f0-9]{32}$/).test(settings.account_id??'')||
    settings.vars?.PORTAL_ORIGIN!=='https://portal.quackstudios.com.au'||settings.workers_dev!==false||settings.preview_urls!==false) {
    throw new Error('Production Worker configuration does not match the release target.');
  }
  const existing=new Set(JSON.parse(wrangler(['list'])).map(binding=>binding.name));
  const example=JSON.parse(await readFile(new URL('wrangler.production.example.jsonc',root),'utf8'));
  const required=example.secrets.required;
  if(operation==='--check') {
    for(const name of [...required,...optional]) console.log(name+' '+(existing.has(name)?'configured':required.includes(name)?'missing':'optional'));
  } else {
    const loaded=parseEnv(await readProvisioningInput(file));
    const allowed=new Set([...required,...optional]);
    if(Object.keys(loaded).some(name=>!allowed.has(name))) throw new Error('The provisioning file contains an unsupported production binding name.');
    if(Object.entries(switches).some(([name,value])=>name in loaded&&loaded[name]!==value)) {
      throw new Error('Provisioning accepts closed or disabled release switches only.');
    }
    const entries=Object.entries(loaded).filter(([name,value])=>value.trim()&&!existing.has(name));
    if(entries.length) {
      wrangler(['bulk'],JSON.stringify(Object.fromEntries(entries)));
      console.log('Provisioned '+entries.map(([name])=>name).join(', ')+'.');
    } else console.log('All supplied bindings are already configured.');
  }
} catch(error) {
  console.error(error instanceof SyntaxError?'The production configuration could not be parsed.':
    error.code==='ENOENT'?'The production configuration or private provisioning file is unavailable.':error.message);
  process.exitCode=1;
}
