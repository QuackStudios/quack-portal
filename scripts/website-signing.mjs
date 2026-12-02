import { open } from 'node:fs/promises';
import { Pool } from 'pg';
import { config } from '../build/server/config.js';
import { uuid } from '../build/server/core.js';
import { websiteSigningKey } from '../build/server/website-signing.js';

const [org,id,output,action]=process.argv.slice(2);
if (!uuid.safeParse(org).success || !uuid.safeParse(id).success ||
    !/^\.env\.website-[a-z0-9-]+$/.test(output??'') || (action&&action!=='--rotate')) {
  console.error('Usage: npm run website:key -- ORGANISATION_UUID WEBSITE_UUID .env.website-NAME [--rotate]');
  process.exitCode=1;
} else {
  let file,pool;
  try {
    const env=config();
    file=await open(output,'wx',0o600);
    pool=new Pool({connectionString:env.DATABASE_URL,connectionTimeoutMillis:8000,max:1});
    const signingKey=await websiteSigningKey(pool,env.INGESTION_MASTER_KEY,org,id,action==='--rotate');
    await file.writeFile('QUACK_ORIGIN='+env.PORTAL_ORIGIN+'\nQUACK_WEBSITE_ID='+id+'\nQUACK_SIGNING_KEY='+signingKey+'\n');
    console.log('Website credentials written to the ignored operator file.');
  } catch {
    console.error('Could not write website credentials. Check the server configuration, site IDs and whether the destination already exists.');
    process.exitCode=1;
  } finally {
    if (file) await file.close();
    if (pool) await pool.end();
  }
}
