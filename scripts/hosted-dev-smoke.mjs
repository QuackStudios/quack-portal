import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { Client, Pool } from 'pg';
import { createApp } from '../build/server/app.js';
import { websiteSigningKey } from '../build/server/website-signing.js';
import { config } from '../build/server/config.js';
import { checkSmokeTarget, readLocalEnv, SetupError, verifyAuth } from './hosted-dev-config.mjs';
import { checkDatabase } from './hosted-dev-db.mjs';
import { checkPortalHealth, JourneyError, safeSmokeError, verifyJourney } from './hosted-dev-journey.mjs';

let app,browser,runtimePool;
let stage='read the dedicated hosted development settings';
const check=(condition,message)=>{if (!condition) throw new SetupError(message);};
try {
  const [primary,runtime,smoke]=await Promise.all([
    readLocalEnv('.env'),readLocalEnv('.env.supabase-smoke-runtime'),readLocalEnv('.env.supabase-smoke')
  ]);
  const uri=checkSmokeTarget(runtime,primary,smoke).href;
  const identities=['AGENCY','MEMBER_A','MEMBER_B'].map(label=>{
    const email=smoke['QUACK_DEV_'+label+'_EMAIL'];
    const password=smoke['QUACK_DEV_'+label+'_PASSWORD'];
    check(email?.includes('@')&&password,'Set QUACK_DEV_'+label+'_EMAIL and QUACK_DEV_'+label+'_PASSWORD in .env.supabase-smoke.');
    return {email,password};
  });
  check(new Set(identities.map(item=>item.email.trim().toLowerCase())).size===3,'Use three distinct confirmed development identities.');
  const env=config(runtime);
  const pool=()=>new Pool({connectionString:uri,connectionTimeoutMillis:8000,max:4});
  await verifyAuth(runtime);
  const db=new Client({connectionString:uri,connectionTimeoutMillis:8000});
  try { await db.connect(); await checkDatabase(db); }
  finally { await db.end(); }

  stage='check production mode and filesystem assets';
  const production=await createApp(config({...runtime,NODE_ENV:'production',PORTAL_ORIGIN:'https://portal.example.invalid'}),pool());
  try {
    const [home,demo,mode,who]=await Promise.all(['/','/demo.mjs','/runtime.mjs','/api/me'].map(url=>production.inject(url)));
    check(home.statusCode===200&&demo.statusCode===404&&mode.body.includes('demoMode = false')&&who.statusCode===401,
      'Production mode failed the demo isolation check.');
    const absent=await readFile(new URL('../dist/demo.mjs',import.meta.url)).then(()=>false,error=>error.code==='ENOENT');
    check(absent,'The production build contains the demo fixture module.');
  } finally { await production.close(); }
  console.log('Production build requires Auth and excludes the demo fixture module.');

  const start=async()=>{
    runtimePool=pool();
    app=await createApp(env,runtimePool);
    await app.listen({host:env.HOST,port:env.PORT});
    await checkPortalHealth(env.PORTAL_ORIGIN);
  };
  stage='start the local authenticated portal';
  await start();
  stage='start the local browser';
  const binary=smoke.PLAYWRIGHT_BROWSER||process.env.PLAYWRIGHT_BROWSER;
  browser=await chromium.launch(binary==='bundled'?{}:binary?{executablePath:binary}:{channel:'chrome'});
  stage='verify the hosted authenticated journey';
  const manifests=new URL('../.quack-smoke/',import.meta.url);
  await mkdir(manifests,{recursive:true});
  await verifyJourney({browser,origin:env.PORTAL_ORIGIN,identities,report:console.log,
    recordFixture:async ({run,...entry})=>{
      await appendFile(new URL(run+'.ndjson',manifests),JSON.stringify({projectRef:runtime.QUACK_DEVELOPMENT_PROJECT_REF,run,...entry})+'\n',{mode:0o600});
    },
    signingKey:(org,id)=>websiteSigningKey(runtimePool,env.INGESTION_MASTER_KEY,org,id),
    restart:async()=>{await app.close(); await start();}});
  console.log('Hosted Supabase browser smoke passed. Synthetic records remain in the development project.');
} catch (error) {
  // Playwright diagnostics can include filled values or invitation URLs.
  console.error(error instanceof SetupError||error instanceof JourneyError?error.message:'Could not '+stage+'. '+safeSmokeError(error));
  process.exitCode=1;
} finally {
  if (browser) await browser.close();
  if (app) await app.close();
}
