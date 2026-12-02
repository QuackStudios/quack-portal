import { offset, period } from '../src/domain.mjs';
import type { Config } from './config.js';
import { HttpError, scope, transaction, type Database } from './core.js';
import { googleService } from './google.js';
import { googleProvider, type GoogleClient } from './google-provider.js';

/** Process one due assignment per invocation. PostgreSQL releases the lock on crash or rollback. */
export function runGoogleSchedule(env:Config,pool:Database,override?:GoogleClient) {
  const google=googleService(env,override);
  return transaction(pool,async db=>{
    const locked=(await db.query('select pg_try_advisory_xact_lock(681412070) as acquired')).rows[0];
    if (!locked.acquired) return {status:'busy'};
    const job=(await db.query('select * from quack.next_google_sync($1,$2)',[!!env.agencyGoogle,!!env.google])).rows[0];
    if (!job) return {status:'idle'};
    const provider=googleProvider.parse(job.provider);
    const org=job.org_id as string;
    await scope(db,'org_id',org);
    await db.query("set local lock_timeout='3s'");
    const current=period(30,job.today);
    const ranges=[current,period(30,offset(current.start,-1))];
    let errorCode:string|undefined;
    let saved=0;
    const session:{access?:string}={};
    for (const range of ranges) {
      try {
        const result=await google.sync(db,org,provider,range,true,session);
        if (result.failure) throw result.failure;
        if (!result.cached) saved++;
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        errorCode=error.code;
        break;
      }
    }
    const interval=provider==='ga4'?env.GOOGLE_GA4_SYNC_MINUTES:env.GOOGLE_GSC_SYNC_MINUTES;
    const delay=errorCode==='google_reauthorise'||errorCode==='google_access'?360:
      errorCode==='google_quota'||errorCode==='google_backoff'?30:errorCode?15:interval;
    await db.query(`update quack.connections set auto_sync_due_at=clock_timestamp()+($3::integer*interval '1 minute')
      where org_id=$1 and provider=$2 and quarantined_at is null`,[org,provider,delay]);
    return {status:errorCode?'error':saved?'success':'cached',provider,org,saved,errorCode};
  });
}
