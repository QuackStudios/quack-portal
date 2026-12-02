import type { PoolClient } from 'pg';
import { z } from 'zod';
import { prospectAuditOrg } from './audit-scope.js';

export class HttpError extends Error {
  constructor(public statusCode: number, public code: string, message: string) {
    super(message);
  }
}
export const forbidden = () => new HttpError(403, 'forbidden', 'You do not have access to this operation.');
export const missing = () => new HttpError(404, 'not_found', 'The requested resource is unavailable.');
export const unauthenticated = () => new HttpError(401, 'sign_in_required', 'Please sign in again.');
export const uuid = z.uuid();
export const text = (max: number) => z.string().trim().min(1).max(max).refine(value => !value.includes('\0'));
export const orgParams = z.object({ org: uuid });
export const resourceParams = orgParams.extend({ id: uuid });
export type Transaction = Pick<PoolClient, 'query'>;
export type Database = {
  connect(): Promise<Transaction & {release(discard: boolean): void | Promise<void>}>;
  end(): Promise<void>;
};
export type Scope = 'org_id' | 'user_id' | 'website_id' | 'invitation_id' | 'audit_ingest_org';

export async function scope(db: Transaction, key: Scope, value: string) {
  await db.query('select set_config($1,$2,true)', ['quack.' + key, value]);
}
export async function transaction<T>(pool: Database, run: (db: Transaction) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  let discard = false;
  try {
    await db.query('begin');
    await db.query('set local role quack_runtime');
    const result = await run(db);
    await db.query('commit');
    return result;
  } catch (error) {
    try { await db.query('rollback'); } catch { discard = true; }
    throw error;
  } finally {
    await db.release(discard);
  }
}

export type Access = 'read' | 'write' | 'admin' | 'agency';
export async function agencyRole(db: Transaction, user: string): Promise<string | undefined> {
  const result = await db.query('select role from quack.agency_roles where user_id=$1', [user]);
  return result.rows[0]?.role;
}
export async function authorise(db: Transaction, user: string, org: string, access: Access, auditIntake = false) {
  if (org.toLowerCase() === prospectAuditOrg && !auditIntake) throw missing();
  const agency = await agencyRole(db, user);
  if (org.toLowerCase() === prospectAuditOrg && !agency) throw forbidden();
  const result = await db.query('select role from quack.memberships where org_id=$1 and user_id=$2', [org, user]);
  const role = result.rows[0]?.role;
  const allowed = agency === 'agency_admin' ||
    (agency === 'agency_staff' && (access === 'read' || access === 'write')) ||
    (access === 'read' && role) ||
    (access === 'write' && ['owner','admin','member'].includes(role)) ||
    (access === 'admin' && ['owner','admin'].includes(role));
  if (!allowed) throw forbidden();
  await scope(db, 'org_id', org);
  const organisation = (await db.query('select * from quack.organisations where id=$1', [org])).rows[0];
  if (!organisation) throw missing();
  return { organisation, role, agency };
}
export async function audit(db: Transaction, org: string, user: string | null, action: string, id: string, changes = {}) {
  await db.query(
    'insert into quack.audit_events(org_id,actor_id,action,target_id,changes) values($1,$2,$3,$4,$5)',
    [org, user, action, id, changes]
  );
}
