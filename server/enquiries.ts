import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { GRADES, STATUSES } from '../src/domain.mjs';
import { audit, HttpError, missing, orgParams, resourceParams, scope, text, transaction, uuid, type Transaction } from './core.js';
import type { Config } from './config.js';
import type { Database } from './core.js';
import type { Tenant, Services } from './portal.js';

const submission = z.strictObject({
  formId: text(100), submissionId: text(150), name: text(150), email: z.email().max(254).optional(),
  phone: text(60).optional(), company: text(150).optional(), subject: text(150).optional(), message: text(5000), service: text(100).default('General enquiry'),
  page: z.url({ protocol: /^https?$/ }).max(1500).optional(), referrer: z.url({ protocol: /^https?$/ }).max(1500).optional(),
  submittedAt: z.iso.datetime({ offset: true }).optional(),
  utm: z.strictObject({ source: text(120).optional(), medium: text(120).optional(), campaign: text(120).optional() }).default({})
}).refine(value => value.email || value.phone, 'Supply an email address or phone number.');
const update = z.strictObject({
  status: z.enum(STATUSES), override: z.enum(GRADES).nullable().default(null),
  saleValue: z.number().min(0).max(10_000_000).multipleOf(0.01).nullable().default(null),
  outcomeDate: z.iso.date().nullable().optional(), outcomeEvidence: text(500).nullable().optional(),
  assignedUser: uuid.nullable().optional(), note: text(1000).optional()
}).refine(value => value.status === 'Won' || value.saleValue === null);
const query = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
  status: z.enum(STATUSES).optional(),
  search:text(150).optional(), sort:z.enum(['latest','oldest','name']).default('latest'),
  grade:z.enum(GRADES).optional(), service:text(100).optional(), source:text(120).optional(),
  start: z.iso.date().optional(), end: z.iso.date().optional()
}).refine(value => !value.start || !value.end || value.start <= value.end);
const leadColumns = `
  e.id, e.website_id as "websiteId", e.name,e.email,e.phone,e.company,e.subject,e.message,e.service,e.page,e.referrer,e.utm,
  to_char(e.submitted_at at time zone o.timezone,'YYYY-MM-DD') as date,
  e.submitted_at as "submittedAt",e.status,e.grade_override as override,e.sale_value::float8 as "saleValue",
  e.sale_currency as "saleCurrency",e.outcome_date::text as "outcomeDate",e.outcome_evidence as "outcomeEvidence",
  e.assigned_user as "assignedUser", e.status='Spam' as spam, true as detail,
  coalesce(e.utm->>'source','Unattributed') as source,
  array(select n.body from quack.enquiry_notes n where (n.org_id,n.enquiry_id)=(e.org_id,e.id) order by n.created_at,n.id) as notes
`;
async function getLead(db: Transaction, org: string, id: string) {
  const lead = (await db.query(`select ${leadColumns} from quack.enquiries e join quack.organisations o
    on o.id=e.org_id where e.org_id=$1 and e.id=$2`, [org,id])).rows[0];
  if (!lead) throw missing();
  return lead;
}

export async function enquiryReport(db:Transaction,org:string,range:{start:string;end:string},organisation:{timezone:string;required:string}) {
  const values=await db.query(`select to_char(submitted_at at time zone $2,'YYYY-MM-DD') as date,
    count(*)::int as enquiries,
    count(*) filter (where grade_override in ('High Potential','Medium Potential') or
       (grade_override is null and strpos(lower(message),lower($5))>0))::int as qualified
    from quack.enquiries where org_id=$1 and submitted_at >= $3::timestamp at time zone $2
       and submitted_at < ($4::date+1)::timestamp at time zone $2 and status<>'Spam' and
       grade_override is distinct from 'Likely Spam'
    group by 1 order by 1`,[org,organisation.timezone,range.start,range.end,organisation.required]);
  const available=await db.query('select 1 from quack.websites where org_id=$1 limit 1',[org]);
  return {range,timezone:organisation.timezone,source:'portal_enquiries',provenance:'observed',
    refreshedAt:new Date().toISOString(),available:!!available.rowCount,points:values.rows};
}

export function enquiryRoutes(app: FastifyInstance, tenant: Tenant) {
  app.get('/api/orgs/:org/enquiries', request => {
    const { org } = orgParams.parse(request.params);
    const filters = query.parse(request.query);
    const order={ latest:'e.submitted_at desc,e.id desc', oldest:'e.submitted_at asc,e.id asc',
      name:'lower(e.name),e.id' }[filters.sort];
    return tenant(request, org, 'write', async db => {
      const result = await db.query(`select ${leadColumns} from quack.enquiries e join quack.organisations o on o.id=e.org_id
        where e.org_id=$1 and ($2::text is null or e.status=$2)
        and ($3::text is null or strpos(lower(concat_ws(' ',e.name,e.email,e.phone,e.company,e.service,e.subject,e.message)),lower($3))>0)
        and ($4::date is null or e.submitted_at >= $4::timestamp at time zone o.timezone)
        and ($5::date is null or e.submitted_at < ($5::date+1)::timestamp at time zone o.timezone)
        and ($6::text is null or e.service=$6)
        and ($7::text is null or coalesce(e.utm->>'source','Unattributed')=$7)
        and ($8::text is null or $8=coalesce(e.grade_override,case
          when e.status='Spam' then 'Likely Spam'
          when strpos(lower(e.message),lower(o.required))=0 then 'Needs Information'
          when length(e.message)>=105 then 'High Potential' else 'Medium Potential' end))
        order by ${order} limit $9 offset $10`,
      [org,filters.status,filters.search,filters.start,filters.end,filters.service,filters.source,filters.grade,filters.limit+1,filters.offset]);
      return { items: result.rows.slice(0,filters.limit), nextOffset: result.rows.length > filters.limit ? filters.offset+filters.limit : null };
    });
  });
  app.get('/api/orgs/:org/enquiries/:id', request => {
    const { org,id } = resourceParams.parse(request.params);
    return tenant(request,org,'write', db => getLead(db,org,id));
  });
  app.patch('/api/orgs/:org/enquiries/:id', request => {
    const { org,id } = resourceParams.parse(request.params);
    const body = update.parse(request.body);
    return tenant(request,org,'write', async (db,user,context) => {
      const old = (await db.query('select status, grade_override, assigned_user from quack.enquiries where org_id=$1 and id=$2 for update',[org,id])).rows[0];
      if (!old) throw missing();
      const assignee = body.assignedUser === undefined ? old.assigned_user : body.assignedUser;
      if (assignee && !(await db.query('select 1 from quack.memberships where org_id=$1 and user_id=$2 and role<>$3',[org,assignee,'viewer'])).rowCount) {
        throw new HttpError(400,'invalid_assignee','Select a current workspace member.');
      }
      await db.query(`update quack.enquiries set status=$3,grade_override=$4,sale_value=$5,
        sale_currency=case when $5::numeric is null then null else coalesce(sale_currency,$6) end,assigned_user=$7,
        outcome_date=case when $3 not in ('Won','Lost') then null when $8 then $9::date else coalesce(outcome_date,(now() at time zone $12)::date) end,
        outcome_evidence=case when $3 not in ('Won','Lost') then null when $10 then $11 else outcome_evidence end,
        updated_at=now() where org_id=$1 and id=$2`,
      [org,id,body.status,body.override,body.saleValue,context.organisation.currency,assignee,
        body.outcomeDate!==undefined,body.outcomeDate,body.outcomeEvidence!==undefined,body.outcomeEvidence,context.organisation.timezone]);
      if (body.note) await db.query('insert into quack.enquiry_notes(org_id,enquiry_id,author_id,body) values($1,$2,$3,$4)',[org,id,user.id,body.note]);
      await audit(db,org,user.id,'Enquiry updated',id,{ previousStatus:old.status,status:body.status,
        previousGrade:old.grade_override,grade:body.override,noteAdded:!!body.note,assigneeChanged:assignee!==old.assigned_user });
      return getLead(db,org,id);
    });
  });
}

export function siteSecret(master: string, id: string, version: string) {
  return createHmac('sha256', Buffer.from(master,'hex')).update(id + ':' + version).digest('hex');
}
function safeUrl(value?: string) {
  if (!value) return null;
  const url = new URL(value);
  return url.origin + url.pathname;
}
async function signedDelivery(pool:Database,env:Config,id:string,time:unknown,signature:unknown,raw:unknown,test=false) {
  const invalid = () => new HttpError(401,'invalid_signature','Submission authentication failed.');
  if (typeof time !== 'string' || !/^\d{10}$/.test(time) || Math.abs(Date.now()/1000-Number(time)) > 300 ||
    typeof signature !== 'string' || !/^[a-f0-9]{64}$/i.test(signature) || !Buffer.isBuffer(raw)) throw invalid();
  return transaction(pool,async db => {
    await scope(db,'website_id',id);
    const site=(await db.query('select org_id,secret_version from quack.websites where id=$1 and enabled',[id])).rows[0];
    if (!site) throw invalid();
    const digest=createHmac('sha256',Buffer.from(siteSecret(env.INGESTION_MASTER_KEY,id,site.secret_version),'hex'))
      .update(time+'.'+id+'.').update(raw).digest();
    if (!timingSafeEqual(digest,Buffer.from(signature,'hex'))) throw invalid();
    let content;
    try { content=JSON.parse(raw.toString('utf8')); } catch { throw new HttpError(400,'invalid_json','Submit a valid JSON body.'); }
    const data=submission.parse(content);
    if (data.submittedAt && Date.parse(data.submittedAt)>Date.now()+300_000) throw new HttpError(400,'invalid_date','Submission date is in the future.');
    await scope(db,'org_id',site.org_id);
    if (!(await db.query('select 1 from quack.organisations where id=$1',[site.org_id])).rowCount) throw invalid();
    const rate=await db.query(`insert into quack.site_delivery_windows(org_id,website_id,minute,deliveries)
      values($1,$2,date_trunc('minute',statement_timestamp()),1)
      on conflict(org_id,website_id) do update set minute=excluded.minute,
      deliveries=case when site_delivery_windows.minute=excluded.minute then site_delivery_windows.deliveries+1 else 1 end
      where site_delivery_windows.minute<excluded.minute or
            (site_delivery_windows.minute=excluded.minute and site_delivery_windows.deliveries<60)
      returning deliveries`,[site.org_id,id]);
    if (!rate.rowCount) throw new HttpError(429,'site_rate_limit','This site is sending submissions too quickly.');
    if (test) {
      const result=await db.query('update quack.websites set last_test_at=now() where org_id=$1 and id=$2 returning last_test_at',[site.org_id,id]);
      return { id,duplicate:false,testedAt:result.rows[0].last_test_at };
    }
    const fingerprint=createHash('sha256').update(raw).digest('hex');
    const inserted=await db.query(`insert into quack.enquiries(org_id,website_id,form_id,submission_id,body_digest,
      name,email,phone,company,subject,message,service,page,referrer,utm,submitted_at)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,coalesce($16,now()))
      on conflict(website_id,form_id,submission_id) do nothing returning id`,
    [site.org_id,id,data.formId,data.submissionId,fingerprint,data.name,data.email,data.phone,data.company,data.subject,
      data.message,data.service,safeUrl(data.page),safeUrl(data.referrer),data.utm,data.submittedAt]);
    if (inserted.rowCount) return { id:inserted.rows[0].id,duplicate:false };
    const existing=(await db.query('select id,body_digest from quack.enquiries where org_id=$1 and website_id=$2 and form_id=$3 and submission_id=$4',
      [site.org_id,id,data.formId,data.submissionId])).rows[0];
    if (existing?.body_digest!==fingerprint) throw new HttpError(409,'submission_conflict','The submission identifier has already been used.');
    return { id:existing.id,duplicate:true };
  });
}

export async function signedOnboardingTest(pool:Database,env:Config,id:string,key:string) {
  const time=String(Math.floor(Date.now()/1000));
  const raw=Buffer.from(JSON.stringify({formId:'quack-onboarding',submissionId:randomUUID(),
    name:'Quack form test',email:'test@example.invalid',message:'Synthetic signed form delivery.'}));
  const signature=createHmac('sha256',Buffer.from(key,'hex')).update(time+'.'+id+'.').update(raw).digest('hex');
  const result=await signedDelivery(pool,env,id,time,signature,raw,true);
  return { testedAt:result.testedAt };
}

export function ingestionRoutes(app: FastifyInstance, { pool,env }: Services) {
  app.register(async routes => {
    routes.removeContentTypeParser('application/json');
    routes.addContentTypeParser('application/json',{ parseAs:'buffer' }, (_request,body,done) => done(null,body));
    routes.post('/api/forms/:id/submissions', {
      bodyLimit: 20_000, config: { rateLimit: { max: 120, timeWindow: '1 minute' } }
    }, async (request,reply) => {
      const {id}=z.object({id:uuid}).parse(request.params);
      const result=await signedDelivery(pool,env,id,request.headers['x-quack-timestamp'],request.headers['x-quack-signature'],request.body);
      request.log.info({ requestId:request.id,siteId:id,duplicate:result.duplicate },'Website delivery accepted');
      return reply.code(result.duplicate?200:201).send(result);
    });
  });
}
