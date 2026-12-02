import {readFile} from 'node:fs/promises';
import {readLocalEnv} from '../scripts/hosted-dev-config.mjs';
import {authActions,authAssetOrigins,authEmail} from './templates.mjs';

async function main() {
  const [target,mode,...extra]=process.argv.slice(2);
  if (!Object.hasOwn(authAssetOrigins,target)||!['--check','--apply'].includes(mode)||extra.length) {
    throw new Error('Use staging or production, followed by --check or --apply.');
  }
  const token=process.env.SUPABASE_ACCESS_TOKEN?.trim();
  if (!token) throw new Error('Set SUPABASE_ACCESS_TOKEN to a Management API credential with Auth config access.');
  const config=await readFile(new URL('../wrangler.production.jsonc',import.meta.url),'utf8').then(JSON.parse);
  const refFor=url=>/^https:\/\/([a-z0-9]{20})\.supabase\.co\/?$/.exec(url)?.[1];
  const productionRef=refFor(config.vars?.SUPABASE_URL);
  const development=target==='staging'?await readLocalEnv('.env.supabase-dev'):undefined;
  const ref=development?refFor(development.SUPABASE_URL):productionRef;
  if (!productionRef||!ref||(development&&(ref===productionRef||ref!==development.QUACK_DEVELOPMENT_PROJECT_REF))) {
    throw new Error('Could not verify isolated Supabase project references.');
  }

  const origin=authAssetOrigins[target];
  const endpoint='https://api.supabase.com/v1/projects/'+ref+'/config/auth';
  const templates=Object.fromEntries(Object.keys(authActions).flatMap(kind=>{
    const {subject,html}=authEmail(kind,undefined,origin+'/');
    return [['mailer_subjects_'+kind,subject],['mailer_templates_'+kind+'_content',html]];
  }));
  async function request(method,body) {
    const response=await fetch(endpoint,{method,redirect:'error',signal:AbortSignal.timeout(15000),
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body});
    if (!response.ok) throw new Error('Supabase Auth config '+method+' returned HTTP '+response.status+'.');
    return method==='GET'?response.json():undefined;
  }
  const before=await request('GET');
  if (before.site_url?.replace(/\/$/,'')!==origin) throw new Error('Supabase Auth Site URL differs from the selected portal origin.');
  const matches=current=>Object.entries(templates).every(([key,value])=>current[key]===value);
  if (matches(before)) {
    console.log('All three '+target+' Auth email templates match.');
    return;
  }
  if (mode==='--check') throw new Error('The '+target+' Auth email templates differ from the approved files.');
  for (const [path,type] of [['audit-ready-paper.jpg','image/jpeg'],['audit-ready-arrow.png','image/png']]) {
    const asset=await fetch(origin+'/'+path,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(10000)});
    if (!asset.ok||!asset.headers.get('content-type')?.startsWith(type)) throw new Error('Portal email asset is unavailable: '+path);
  }
  await request('PATCH',JSON.stringify(templates));
  if (!matches(await request('GET'))) throw new Error('Supabase accepted the update, but read-back did not match all six fields.');
  console.log('Updated and verified all three '+target+' Auth email templates.');
}

try {
  await main();
} catch(error) {
  console.error(error.message);
  process.exitCode=1;
}
