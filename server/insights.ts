import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { observe } from '../src/domain.mjs';
import { HttpError, missing, orgParams } from './core.js';
import type { Config } from './config.js';
import type { Tenant } from './portal.js';

const insightType=z.enum(['backlog','source']);
const evidenceSchema=z.object({ count:z.number().int().nonnegative(), total:z.number().int().nonnegative(),
  otherCount:z.number().int().nonnegative().optional(), otherTotal:z.number().int().nonnegative().optional() });
const advice={
  triage_oldest:'Review the oldest enquiries first. Confirm which ones still need a reply.',
  assign_follow_up:'Assign someone to review open enquiries and agree when to follow up.',
  compare_landing_pages:'Compare the service details and enquiry forms on the relevant landing pages.',
  review_source_quality:'Review the enquiries from each source before changing acquisition spend.'
} as const;
const actionsByType={ backlog:['triage_oldest','assign_follow_up'],source:['compare_landing_pages','review_source_quality'] } as const;
type Action=keyof typeof advice;
type Insight=z.infer<typeof insightType>;
type Evidence=z.infer<typeof evidenceSchema>;
type Interpretation={action:Action;inputTokens:number;outputTokens:number};
export interface InsightInterpreter {
  interpret(insight:Insight,evidence:Evidence):Promise<Interpretation>;
}
export function openAIInterpreter(key:string,model:string,fetcher:typeof fetch=fetch):InsightInterpreter {
  return { async interpret(insight,evidence) {
    const allowed=actionsByType[insight];
    const result=await fetcher('https://api.openai.com/v1/responses',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
      body:JSON.stringify({model,store:false,max_output_tokens:160,
        instructions:'Choose one allowed action using only the aggregate evidence. count and total are qualified enquiries and submissions per group for source; they are aged new enquiries and submissions for backlog.',
        input:JSON.stringify({insight,evidence}),
        text:{format:{type:'json_schema',name:'portal_advice',strict:true,
          schema:{type:'object',properties:{action:{type:'string',enum:allowed}},required:['action'],additionalProperties:false}}}
      })
    });
    if (!result.ok) throw new Error('Interpreter request failed');
    const response=z.object({status:z.literal('completed'),usage:z.object({
      input_tokens:z.number().int().nonnegative(),output_tokens:z.number().int().nonnegative()
    }),output:z.array(z.object({content:z.array(z.object({type:z.string(),text:z.string().max(600).optional()})).optional()}))}).parse(await result.json());
    const output=response.output.flatMap(item=>item.content??[]).find(item=>item.type==='output_text');
    const choice=z.strictObject({action:z.enum(allowed)}).parse(JSON.parse(output?.text??''));
    return {action:choice.action,inputTokens:response.usage.input_tokens,outputTokens:response.usage.output_tokens};
  } };
}

export function insightRoutes(app:FastifyInstance,tenant:Tenant,env:Config,override?:InsightInterpreter) {
  const configured=env.ai;
  const provider=configured?(override??openAIInterpreter(configured.key,configured.model)):null;
  const version='1';
  app.post('/api/orgs/:org/insights/:insight/interpret',{config:{rateLimit:{max:10,timeWindow:'1 minute'}}},async request=>{
    const {org,insight}=orgParams.extend({insight:insightType}).parse(request.params);
    const range=z.strictObject({start:z.iso.date(),end:z.iso.date()}).refine(value=>{
      const days=(Date.parse(value.end)-Date.parse(value.start))/86_400_000+1;
      return days>0 && days<=365;
    }).parse(request.body);
    const fallback=()=>({mode:'rules',recommendation:advice[actionsByType[insight][0]]});
    if (!configured||!provider) return tenant(request,org,'write',async()=>fallback());
    const prepared=await tenant(request,org,'write',async (db,user,{organisation})=>{
      await db.query('select 1 from quack.organisations where id=$1 for update',[org]);
      const leads=(await db.query(`select status,status='Spam' as spam,true as detail,grade_override as override,
        message,coalesce(utm->>'source','Unattributed') as source,
        to_char(submitted_at at time zone $2,'YYYY-MM-DD') as date
        from quack.enquiries where org_id=$1 and submitted_at >= $3::timestamp at time zone $2
        and submitted_at < ($4::date+1)::timestamp at time zone $2 limit 5001`,
        [org,organisation.timezone,range.start,range.end])).rows;
      if (leads.length>5000) throw new HttpError(422,'large_insight_window','Choose a shorter period.');
      const settings={reviewThreshold:organisation.review_threshold,minSource:organisation.min_source};
      const item=observe({leads},range,organisation.required,settings).find(item=>item.id===insight);
      if (!item) throw missing();
      const evidence=evidenceSchema.parse(item.measurement);
      const hash=createHash('sha256').update(JSON.stringify({insight,range,evidence,model:configured.model,version})).digest('hex');
      const cached=(await db.query("select action from quack.ai_runs where org_id=$1 and evidence_digest=$2 and status='success' limit 1",[org,hash])).rows[0];
      const parsed=z.enum(actionsByType[insight]).safeParse(cached?.action);
      if (parsed.success) return {cached:parsed.data};
      const pending=(await db.query("select 1 from quack.ai_runs where org_id=$1 and evidence_digest=$2 and status='pending' and created_at>now()-interval '2 minutes' limit 1",[org,hash])).rowCount;
      if (pending) return {};
      const count=(await db.query("select count(*)::int as total from quack.ai_runs where org_id=$1 and created_at>=date_trunc('day',now(),'UTC')",[org])).rows[0].total;
      if (count>=configured.dailyLimit) return {};
      const row=(await db.query(`insert into quack.ai_runs(org_id,actor_id,insight_type,period_start,period_end,evidence_digest,model,prompt_version,status)
        values($1,$2,$3,$4,$5,$6,$7,$8,'pending') returning id`,[org,user.id,insight,range.start,range.end,hash,configured.model,version])).rows[0];
      return {id:row.id as string,evidence};
    });
    if (prepared.cached) return {mode:'ai',recommendation:advice[prepared.cached]};
    if (!prepared.evidence || !prepared.id) return fallback();
    let result:Interpretation|undefined;
    try {
      const response=await provider.interpret(insight,prepared.evidence);
      const parsed=z.object({action:z.enum(actionsByType[insight]),inputTokens:z.number().int().nonnegative(),
        outputTokens:z.number().int().min(0).max(160)}).safeParse(response);
      if (parsed.success) result=parsed.data;
    } catch {}
    await tenant(request,org,'write',async db=> {
      await db.query('update quack.ai_runs set status=$3,action=$4,input_tokens=$5,output_tokens=$6 where org_id=$1 and id=$2',
        [org,prepared.id,result?'success':'error',result?.action,result?.inputTokens,result?.outputTokens]);
    });
    return result?{mode:'ai',recommendation:advice[result.action]}:fallback();
  });
}
