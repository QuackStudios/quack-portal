import { proRateLimit, submitPro } from './audit-pro.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Config } from './config.js';
import { clientReport } from './audit-contract.js';
import { audit, HttpError, missing, resourceParams, transaction, uuid, type Database, type Transaction } from './core.js';

type AgencyAccess = <T>(request:FastifyRequest,org:string,internal:boolean,run:(db:Transaction,user:string)=>Promise<T>)=>Promise<T>;
// Manager-created links use base64url. Transactional email links use hex HMACs.
const tokenPattern = /^(?:[A-Za-z0-9_-]{43}|[a-f0-9]{64})$/;
const shareParams = z.object({share:uuid});
const shareImageParams = shareParams.extend({view:z.enum(['desktop','mobile','service','contact'])});
const revisionQuery = z.object({revision:z.coerce.number().int().positive()});
const lifetime = z.strictObject({days:z.union([z.literal(1),z.literal(7),z.literal(30)])});
const digest = (token:string) => createHash('sha256').update(token,'ascii').digest('hex');
const shareCache = {'X-Robots-Tag':'noindex, nofollow, noarchive','Cache-Control':'private, no-store'};
const publicPath = '/api/audit-shares/';

export function auditShareRoutes(app:FastifyInstance,pool:Database,env:Config,access:AgencyAccess,readAsset:(file:string)=>Promise<Buffer>) {
  const cookie = (env.secure ? '__Secure-' : '') + 'quack_audit_share';
  const manager = '/api/orgs/:org/audit-review/:id/shares';
  const fields = 'id,revision,created_at,expires_at,revoked_at';
  function proof(token: string | undefined) {
    if (!token || !tokenPattern.test(token)) throw missing();
    return digest(token);
  }
  async function read(share:string,hash:string) {
    return transaction(pool,async db => {
      const {rows:[row]}=await db.query('select * from quack.shared_audit_report($1,$2)',[share,hash]);
      if (!row) throw missing();
      return row;
    });
  }
  async function approved(db:Transaction,org:string,id:string,lock=false) {
    const {rows:[row]}=await db.query('select revision from quack.website_audit_snapshots where org_id=$1 and id=$2 order by revision desc limit 1',[org,id]);
    if (!row) throw missing();
    if (lock) await db.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[org+'/'+id]);
    return row.revision as number;
  }

  app.get(manager,async (request,reply) => {
    reply.headers(shareCache);
    const {org,id}=resourceParams.parse(request.params);
    return access(request,org,true,async db => {
      await approved(db,org,id);
      return {shares:(await db.query('select '+fields+' from quack.website_audit_shares where org_id=$1 and audit_id=$2 order by created_at desc limit 100',[org,id])).rows};
    });
  });
  app.post(manager,{config:{rateLimit:{max:20,timeWindow:'1 minute'}}},async (request,reply) => {
    reply.headers(shareCache);
    const {org,id}=resourceParams.parse(request.params);
    const {days}=lifetime.parse(request.body);
    const share=randomUUID();
    const token=randomBytes(32).toString('base64url');
    const created=await access(request,org,true,async (db,user) => {
      const revision=await approved(db,org,id,true);
      const result=await db.query(
        'select count(*)::int as count from quack.website_audit_shares where org_id=$1 and audit_id=$2 and revoked_at is null and expires_at>now()',[org,id]);
      if (result.rows[0].count>=20) throw new HttpError(409,'audit_share_limit','Revoke an active share before creating another.');
      const {rows:[row]}=await db.query(
        'insert into quack.website_audit_shares(id,org_id,audit_id,revision,token_digest,created_by,expires_at) '+
        "values($1,$2,$3,$4,$5,$6,now()+$7::int*interval '1 day') returning "+fields,[share,org,id,revision,digest(token),user,days]);
      await audit(db,org,user,'website_audit.share_created',id,{share,revision});
      return row;
    });
    return reply.code(201).send({...created,url:env.auditPublicOrigin+'/audit/shared/'+share+'#'+token});
  });
  app.delete(manager+'/:share',async (request,reply) => {
    reply.headers(shareCache);
    const {org,id,share}=resourceParams.extend({share:uuid}).parse(request.params);
    await access(request,org,true,async (db,user) => {
      const result=await db.query('update quack.website_audit_shares set revoked_at=now() where org_id=$1 and audit_id=$2 and id=$3 and revoked_at is null',[org,id,share]);
      if (result.rowCount) await audit(db,org,user,'website_audit.share_revoked',id,{share});
      else if (!(await db.query('select id from quack.website_audit_shares where org_id=$1 and audit_id=$2 and id=$3',[org,id,share])).rowCount) throw missing();
    });
    return reply.code(204).send();
  });

  app.get('/audit/shared/:share',async (_request,reply) =>
    reply.headers(shareCache).type('text/html; charset=utf-8').send(await readAsset('audit-shared.html')));
  app.post(publicPath+':share/session',{config:{rateLimit:{max:24,timeWindow:'1 minute'}}},async (request,reply) => {
    reply.headers(shareCache);
    const {share}=shareParams.parse(request.params);
    const token=request.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
    const row=await read(share,proof(token));
    const expires=new Date(row.expires_at);
    return reply.setCookie(cookie,token!,{path:publicPath+share,secure:env.secure,httpOnly:true,sameSite:'strict',expires})
      .code(204).send();
  });
  app.get(publicPath+':share',async (request,reply) => {
    reply.headers(shareCache);
    const {share}=shareParams.parse(request.params);
    const row=await read(share,proof(request.cookies[cookie]));
    return {report:clientReport(row.payload,publicPath+share,row.revision),revision:row.revision};
  });
  app.post(publicPath+':share/pro-request',proRateLimit,async (request,reply) => {
    reply.headers(shareCache);
    const {share}=shareParams.parse(request.params);
    const hash=proof(request.cookies[cookie]);
    return transaction(pool,db => submitPro(db,'shared',share,null,hash,request.body));
  });
  app.get(publicPath+':share/images/:view',async (request,reply) => {
    reply.headers(shareCache);
    const {share,view}=shareImageParams.parse(request.params);
    const {revision}=revisionQuery.parse(request.query);
    const hash=proof(request.cookies[cookie]);
    const {rows:[row]}=await transaction(pool,db => db.query('select quack.shared_audit_image($1,$2,$3,$4) as content',[share,hash,revision,view]));
    if (!row?.content) throw missing();
    return reply.type('image/png').send(row.content);
  });
}
