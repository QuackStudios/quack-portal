import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { ownerSettings,checkRuntime,databaseEndpoint,checkSmokeTarget,localOrigin } from '../scripts/hosted-dev-config.mjs';
import { checkpoint, checkPortalHealth, JourneyError, safeSmokeError } from '../scripts/hosted-dev-journey.mjs';

const ref='aaaaaaaaaaaaaaaaaaaa';
const auth={QUACK_DEVELOPMENT_PROJECT_REF:ref,SUPABASE_URL:'https://'+ref+'.supabase.co',SUPABASE_ANON_KEY:'sb_publishable_test'};
const host='aws-1-ap-southeast-2.pooler.supabase.com';
const ca='C:/Example path/supabase-ca.crt';
const inputs={...auth,MIGRATION_DATABASE_URL:'postgresql://postgres.'+ref+':fixture%40password@'+host+':5432/postgres?sslmode=require',
  QUACK_DEV_CA_FILE:ca,QUACK_DEV_AGENCY_USER_ID:'40000000-0000-4000-8000-000000000001'};
test('hosted development pairs its project reference to both endpoints and enforces verified TLS',()=>{
  const verified=ownerSettings(inputs);
  assert.equal(verified.sessionPooler,true);
  assert.equal(verified.url.searchParams.get('sslmode'),'verify-full');
  assert.equal(verified.url.searchParams.get('sslrootcert'),ca);
  const direct='postgresql://postgres:fixture@db.'+ref+'.supabase.co:5432/postgres';
  assert.equal(databaseEndpoint(direct,ref,'postgres','Fixture').sessionPooler,false);
  assert.throws(()=>ownerSettings({...inputs,SUPABASE_URL:'https://another-project.supabase.co'}),/must match/);
  assert.throws(()=>ownerSettings({...inputs,SUPABASE_ANON_KEY:'sb_secret_fixture'}),/publishable key/);
  assert.throws(()=>ownerSettings({...inputs,MIGRATION_DATABASE_URL:inputs.MIGRATION_DATABASE_URL.replace('5432','6543')}),/port 5432/);
  assert.throws(()=>ownerSettings({...inputs,MIGRATION_DATABASE_URL:inputs.MIGRATION_DATABASE_URL.replace('postgres.'+ref,'postgres.'+'b'.repeat(20))}),/matching project/);
});

test('smoke checkpoints keep operation names and recognised codes while suppressing raw diagnostics',async()=>{
  const privateValue='test-only-secret';
  const wrapped=new TypeError('fetch failed: '+privateValue,{cause:{code:'UND_ERR_SOCKET'}});
  await assert.rejects(checkpoint('Check /readyz after restart',async()=>{throw wrapped;}),{
    name:'Error',message:'Check /readyz after restart failed. The HTTP connection closed before a response arrived. (UND_ERR_SOCKET)'
  });
  const playwrightError=Object.assign(new Error('Playwright diagnostic '+privateValue),{name:'TimeoutError'});
  assert.equal(safeSmokeError(playwrightError),'The operation timed out.');
  assert.equal(safeSmokeError(new Error('page.reload: net::ERR_CONNECTION_RESET '+privateValue)),
    'The browser connection was reset. (ERR_CONNECTION_RESET)');
  assert.doesNotMatch(safeSmokeError(new Error('postgresql://'+privateValue)),new RegExp(privateValue));
  await assert.rejects(checkpoint('Read the persisted project',async()=>{
    throw new JourneyError('Expected the saved project and completed milestone after restart.');
  }),/Read the persisted project failed. Expected the saved project and completed milestone after restart./);
});

test('health and readiness probes open new sockets across restart and report a readiness failure',async()=>{
  const sockets=new Set();
  const seen=[];
  const makeServer=(ready=200)=>createServer((request,response)=>{
    sockets.add(request.socket);
    seen.push([request.url,request.headers.connection]);
    response.writeHead(request.url==='/readyz'?ready:200).end('probe');
  });
  let server=makeServer();
  const start=async port=>{
    const listening=once(server,'listening');
    server.listen(port,'127.0.0.1');
    await listening;
  };
  const stop=()=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  await start(0);
  const {port}=server.address();
  const origin='http://127.0.0.1:'+port;
  try {
    await checkPortalHealth(origin);
    await stop();
    server=makeServer();
    await start(port);
    await checkPortalHealth(origin);
    assert.equal(sockets.size,4);
    assert.equal(seen.length,4);
    assert.ok(seen.every(([,connection])=>connection==='close'));
    await stop();
    server=makeServer(503);
    await start(port);
    await assert.rejects(checkPortalHealth(origin),/Check \/readyz failed. Expected HTTP 200, received 503./);
  } finally { if (server.listening) await stop(); }
});

test('runtime checks reject owner credentials, production configuration and insecure TLS',()=>{
  const url=new URL('postgresql://quack_login.'+ref+':fixture@'+host+':5432/postgres');
  url.search=new URLSearchParams({sslmode:'verify-full',sslrootcert:ca});
  const values={...auth,DATABASE_URL:url.href,PORTAL_ORIGIN:localOrigin,PORT:'4173',HOST:'127.0.0.1',NODE_ENV:'development',INGESTION_MASTER_KEY:'ab'.repeat(32)};
  assert.equal(checkRuntime(values).username,'quack_login.'+ref);
  assert.throws(()=>checkSmokeTarget(values,values,{QUACK_DEV_SMOKE_PROJECT_REF:ref}),/separately configured/);
  const secondary='b'.repeat(20);
  const dedicated={...values,QUACK_DEVELOPMENT_PROJECT_REF:secondary,SUPABASE_URL:'https://'+secondary+'.supabase.co',
    DATABASE_URL:url.href.replace('quack_login.'+ref,'quack_login.'+secondary)};
  assert.throws(()=>checkSmokeTarget(dedicated,values,{QUACK_DEV_SMOKE_PROJECT_REF:ref}),/explicit project reference/);
  assert.equal(checkSmokeTarget(dedicated,values,{QUACK_DEV_SMOKE_PROJECT_REF:secondary}).username,'quack_login.'+secondary);
  assert.throws(()=>checkRuntime({...values,DATABASE_URL:ownerSettings(inputs).url.href}),/expected database role/);
  assert.throws(()=>checkRuntime({...values,NODE_ENV:'production'}),/dedicated loopback/);
  assert.throws(()=>checkRuntime({...values,MIGRATION_DATABASE_URL:inputs.MIGRATION_DATABASE_URL}),/dedicated loopback/);
  assert.throws(()=>checkRuntime({...values,DATABASE_URL:url.href.replace('verify-full','no-verify')}),/verify-full TLS/);
});
