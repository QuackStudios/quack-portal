import { readdir,readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { databaseEndpoint } from './hosted-dev-config.mjs';

const directory=new URL('../migrations/',import.meta.url);
export async function applyMigrations(client,onApplied=()=>{}) {
  await client.query('select pg_advisory_lock(681412067)');
  try {
    await client.query('create schema if not exists quack_migrations');
    await client.query('revoke all on schema quack_migrations from public');
    await client.query('create table if not exists quack_migrations.applied (file text primary key, hash text not null, applied_at timestamptz not null default now())');
    for (const file of (await readdir(directory)).filter(file => /^\d+_[a-z_]+\.sql$/.test(file)).sort()) {
      const sql=(await readFile(new URL(file,directory),'utf8')).replace(/\r\n/g,'\n');
      const hash=createHash('sha256').update(sql).digest('hex');
      const existing=(await client.query('select hash from quack_migrations.applied where file=$1',[file])).rows[0];
      if (existing && existing.hash!==hash) throw new Error('Applied migration changed: '+file);
      if (existing) continue;
      await client.query('begin');
      try {
        await client.query(sql);
        await client.query('insert into quack_migrations.applied(file,hash) values($1,$2)',[file,hash]);
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw new Error('Migration failed: '+file+failureCode(error),{cause:error});
      }
      onApplied(file);
    }
  } finally {
    await client.query('select pg_advisory_unlock(681412067)');
  }
}

export function failureCode(error) {
  return typeof error?.code==='string' && /^[A-Z0-9_]{3,45}$/.test(error.code) ? ' ('+error.code+')' : '';
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  let connectionString=process.env.MIGRATION_DATABASE_URL;
  if(connectionString&&process.argv.includes('--production')) {
    try {
      const settings=JSON.parse(await readFile(new URL('../wrangler.production.jsonc',import.meta.url),'utf8'));
      const ref=/^https:\/\/([a-z0-9]{20})\.supabase\.co$/.exec(settings.vars?.SUPABASE_URL)?.[1];
      if(settings.name!=='quack-portal-production'||!ref||process.env.QUACK_PRODUCTION_PROJECT_REF!==ref||
        process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0') throw new Error();
      const {url}=databaseEndpoint(connectionString,ref,'postgres','MIGRATION_DATABASE_URL');
      if(url.searchParams.get('sslmode')!=='verify-full'||!url.searchParams.get('sslrootcert')) throw new Error();
      connectionString=url.href;
    } catch {
      console.error('Production migration settings must match the approved Supabase project and use verify-full TLS.');
      process.exit(1);
    }
  }
  if (!connectionString) {
    console.error('Set MIGRATION_DATABASE_URL to an authorised migration connection.');
    process.exitCode=1;
  } else {
    const client=new Client({connectionString,connectionTimeoutMillis:8000});
    try {
      await client.connect();
      await applyMigrations(client,file=>console.log('Applied '+file));
    } catch (error) {
      const known=error instanceof Error && /^(Migration failed|Applied migration changed): \d+_[a-z_]+\.sql(?: \([A-Z0-9_]+\))?$/.test(error.message);
      console.error(known?error.message:'Database migration could not complete'+failureCode(error)+'.');
      process.exitCode=1;
    } finally {
      await client.end();
    }
  }
}
