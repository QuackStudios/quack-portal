import { createHmac, createHash, pbkdf2Sync, randomBytes } from 'node:crypto';
import { SetupError, runtimeRole } from './hosted-dev-config.mjs';

function passwordVerifier(password) {
  const salt=randomBytes(16);
  const rounds=4096;
  const key=pbkdf2Sync(password,salt,rounds,32,'sha256');
  const storedKey=createHash('sha256').update(createHmac('sha256',key).update('Client Key').digest()).digest('base64');
  const serverKey=createHmac('sha256',key).update('Server Key').digest('base64');
  return 'SCRAM-SHA-256$'+rounds+':'+salt.toString('base64')+'$'+storedKey+':'+serverKey;
}

export async function verifyAgencyIdentity(client,agencyId) {
  const user=await client.query('select 1 from auth.users where id=$1 and email_confirmed_at is not null and email is not null',[agencyId]);
  if (user.rowCount!==1) throw new SetupError('QUACK_DEV_AGENCY_USER_ID must be an email-confirmed user in the development project.');
}

export async function provisionDevelopment(client,agencyId,password) {
  await client.query('begin');
  try {
    await client.query('select pg_advisory_xact_lock(681412068)');
    const login=await client.query('select 1 from pg_roles where rolname=$1',[runtimeRole]);
    if (!login.rowCount) {
      const verifier=passwordVerifier(password);
      // The generated SCRAM verifier contains no SQL delimiters or plaintext password.
      await client.query("create role quack_login login noinherit nocreaterole nocreatedb password '"+verifier+"'");
      await client.query('grant quack_runtime to quack_login');
    }
    const existing=await client.query('select role from quack.agency_roles where user_id=$1',[agencyId]);
    if (existing.rowCount && existing.rows[0].role!=='agency_admin') {
      throw new SetupError('The selected Auth user already has a different agency role. Review the role in the development database.');
    }
    await client.query("insert into quack.agency_roles(user_id,role) values($1,'agency_admin') on conflict do nothing",[agencyId]);
    const assigned=await client.query('select role from quack.agency_roles where user_id=$1',[agencyId]);
    if (assigned.rows[0]?.role!=='agency_admin') throw new SetupError('The agency role could not be assigned to this user.');
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  }
}

export async function checkDatabase(client) {
  const session=(await client.query(`
    select current_user as role, rolcanlogin as login, rolinherit as inherits,
      (rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication) as elevated,
      has_schema_privilege(current_user,'quack','USAGE') as direct_access
    from pg_roles where rolname=current_user
  `)).rows[0];
  if (session?.role!==runtimeRole || !session.login || session.inherits || session.elevated ||
      session.direct_access || !client.connection.stream.encrypted) {
    throw new SetupError('The runtime connection must use verified TLS and a restricted quack_login role.');
  }
  await client.query('begin');
  try {
    await client.query('set local role quack_runtime');
    const row=(await client.query(`
      select r.rolsuper or r.rolbypassrls or r.rolcanlogin or r.rolcreaterole or r.rolcreatedb or r.rolreplication as elevated,
        (select count(*)::int from pg_class c join pg_namespace n on n.oid=c.relnamespace
          where n.nspname='quack' and c.relkind='r' and c.relname<>'service_catalogue'
          and (not c.relrowsecurity or pg_has_role(current_user,c.relowner,'MEMBER'))) as unprotected,
        (select count(*)::int from pg_roles p where p.rolname in ('anon','authenticated')
          and has_schema_privilege(p.oid,'quack','USAGE')) as exposed
      from pg_roles r where r.rolname=current_user
    `)).rows[0];
    const probes=(await client.query(`select
      (select count(*)::int from quack.organisations) as unscoped,
      (select count(*)::int from quack.enquiries) as unscoped_enquiries,
      (select count(*)::int from quack.service_catalogue) as services,
      (select 1 from quack.site_delivery_windows limit 1),
      (select 1 from quack.reporting_snapshots limit 1),
      (select 1 from quack.ai_runs limit 1)`)).rows[0];
    if (!row || row.elevated || row.unprotected || row.exposed || probes.unscoped || probes.unscoped_enquiries || !probes.services) {
      throw new SetupError('The runtime role, RLS or API-role schema permissions did not pass the database check.');
    }
  } finally {
    await client.query('rollback');
  }
}
