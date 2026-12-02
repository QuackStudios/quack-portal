import { Client } from 'pg';
import { checkRuntime, ownerSettings, readLocalEnv } from './hosted-dev-config.mjs';

const business = 'andrew@quackstudios.com.au';
const current = 'andrewschwantes27@gmail.com';
const org = 'd3e56094-f160-49fb-b9c5-8b4de3bfe11b';
let db;
let failure = 'Could not stage the business-email administrator.';

try {
  const runtime = await readLocalEnv('.env');
  checkRuntime(runtime);
  const owner = ownerSettings(await readLocalEnv('.env.supabase-dev'));
  if (owner.ref !== runtime.QUACK_DEVELOPMENT_PROJECT_REF) throw new Error();

  db = new Client({ connectionString: owner.url.href, connectionTimeoutMillis: 8000 });
  await db.connect();
  await db.query('begin');
  const previous = await db.query(`select a.user_id from auth.users u
    join quack.agency_roles a on a.user_id=u.id where lower(u.email)=$1
    and u.email_confirmed_at is not null and a.role='agency_admin' for update of a`, [current]);
  if (previous.rowCount !== 1 || previous.rows[0].user_id !== owner.agencyId) {
    failure = 'The expected current agency administrator was not verified.';
    throw new Error();
  }
  const candidate = await db.query(`select id,email_confirmed_at,encrypted_password is not null
    and encrypted_password<>'' as password_set from auth.users where lower(email)=$1`, [business]);
  const user = candidate.rows[0];
  if (candidate.rowCount !== 1 || !user.email_confirmed_at || !user.password_set) {
    failure = 'Invite the business email, confirm the inbox, and set the password before staging the agency role.';
    throw new Error();
  }
  const role = await db.query('select role from quack.agency_roles where user_id=$1 for update',[user.id]);
  if (role.rowCount && role.rows[0].role !== 'agency_admin') {
    failure = 'The business account already has a different agency role. Review it before continuing.';
    throw new Error();
  }
  if (!role.rowCount) {
    await db.query("insert into quack.agency_roles(user_id,role) values($1,'agency_admin')",[user.id]);
    await db.query(`insert into quack.audit_events(org_id,actor_id,action,target_id,changes)
      values($1,$2,'Business agency administrator staged',$3,$4)`,[org,owner.agencyId,user.id,{role:'agency_admin'}]);
  }
  await db.query('commit');
  console.log('Business agency access staged. Sign in with the business email in a fresh browser profile and verify Agency Admin.');
} catch {
  await db?.query('rollback').catch(() => {});
  console.error(failure);
  process.exitCode = 1;
} finally {
  await db?.end().catch(() => {});
}
