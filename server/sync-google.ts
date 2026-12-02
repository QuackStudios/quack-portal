import { Pool } from 'pg';
import { z } from 'zod';
import { offset, period } from '../src/domain.mjs';
import { config } from './config.js';
import { HttpError, scope, transaction, uuid } from './core.js';
import { googleService } from './google.js';
import { googleProvider } from './google-provider.js';

const env=config();
const orgs=z.array(uuid).min(1).parse(env.GOOGLE_SYNC_ORGS?.split(',').map(item=>item.trim())??[]);
const jobs=googleService(env);
if (!env.google && !env.agencyGoogle) throw new Error('Configure Google OAuth before running sync.');
const pool=new Pool({connectionString:env.DATABASE_URL,max:1,connectionTimeoutMillis:5000,
  statement_timeout:10000,idle_in_transaction_session_timeout:20000});
try {
  for (const org of new Set(orgs)) {
    try {
      const intervals=await transaction(pool,async db=>{
        await scope(db,'org_id',org);
        const row=(await db.query(`select to_char(now() at time zone timezone,'YYYY-MM-DD') as today
          from quack.organisations where id=$1`,[org])).rows[0];
        if (!row) throw new Error('Unknown workspace');
        const providers=(await db.query(`select provider from quack.connections where org_id=$1 and external_id is not null
          and quarantined_at is null and (encrypted_refresh is not null or agency_grant)`,[org])).rows.flatMap(item=>{
          const parsed=googleProvider.safeParse(item.provider);
          return parsed.success?[parsed.data]:[];
        });
        const current=period(30,row.today);
        return {providers,ranges:[current,period(30,offset(current.start,-1))]};
      });
      for (const provider of intervals.providers) {
        for (const range of intervals.ranges) {
          try {
            const result=await transaction(pool,async db=>{
              await scope(db,'org_id',org);
              return jobs.sync(db,org,provider,range,true);
            });
            if (result.failure) throw result.failure;
            console.log(JSON.stringify({event:'google_sync',org,provider,range,status:result.cached?'cached':'success'}));
          } catch (error) {
            const code=error instanceof HttpError?error.code:'sync_failed';
            console.error(JSON.stringify({event:'google_sync',org,provider,range,status:'error',code}));
            process.exitCode=1;
            break;
          }
        }
      }
    } catch {
      console.error(JSON.stringify({event:'google_sync_workspace',org,status:'error'}));
      process.exitCode=1;
    }
  }
} finally {
  await pool.end();
}
