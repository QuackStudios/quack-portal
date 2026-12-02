import { z } from 'zod';
import { HttpError } from './core.js';

export const googleProvider = z.enum(['ga4','gsc']);
export type GoogleProvider = z.infer<typeof googleProvider>;
type Grant = GoogleProvider | 'agency';
export type Range = { start:string; end:string };
type Fetch = typeof fetch;
const scopes = {
  ga4:'https://www.googleapis.com/auth/analytics.readonly',
  gsc:'https://www.googleapis.com/auth/webmasters.readonly'
};
const grantScopes=(grant:Grant)=>grant==='agency'?Object.values(scopes):[scopes[grant]];
export const googleFailure = (status: number) => new HttpError(502,
  status===429 ? 'google_quota' : status===401||status===403 ? 'google_access' : 'google_unavailable',
  status===429 ? 'Google reporting quota is temporarily exhausted.' :
  status===401||status===403 ? 'Google reporting access was denied. Review the connection.' : 'Google reporting is temporarily unavailable.');

async function request<T>(fetcher:Fetch,url:string,result:z.ZodType<T>, options:RequestInit={}) {
  let response;
  try { response=await fetcher(url,{ ...options,signal:AbortSignal.timeout(8000),redirect:'manual' }); }
  catch { throw googleFailure(503); }
  if (!response.ok) {
    if (url==='https://oauth2.googleapis.com/token' && response.status===400) {
      const detail=await response.json().catch(()=>null);
      if (detail?.error==='invalid_grant') throw new HttpError(502,'google_reauthorise','Reconnect the Google account to restore access.');
    }
    if (response.status===403) {
      const detail=await response.json().catch(()=>null);
      const reasons=detail?.error?.errors;
      if (Array.isArray(reasons)&&reasons.some(item=>['quotaExceeded','rateLimitExceeded','userRateLimitExceeded','dailyLimitExceeded'].includes(item?.reason))) {
        throw googleFailure(429);
      }
    }
    throw googleFailure(response.status);
  }
  const parsed=result.safeParse(await response.json().catch(()=>null));
  if (!parsed.success) throw googleFailure(502);
  return parsed.data;
}
const token = z.object({ access_token:z.string().min(1),refresh_token:z.string().min(1).optional(),scope:z.string().optional() });
const gaReport = z.object({
  rows:z.array(z.object({
    dimensionValues:z.array(z.object({ value:z.string() })).optional(),
    metricValues:z.array(z.object({ value:z.string() }))
  })).default([]),
  metadata:z.object({ timeZone:z.string().optional(),subjectToThresholding:z.boolean().optional(),dataLossFromOtherRow:z.boolean().optional() }).optional()
});
const gscReport = z.object({
  rows:z.array(z.object({ keys:z.array(z.string()).optional(),clicks:z.number().nonnegative(),impressions:z.number().nonnegative(),
    ctr:z.number().min(0).max(1),position:z.number().nonnegative() })).default([])
});
const propertyList=z.object({
  accountSummaries:z.array(z.object({ propertySummaries:z.array(z.object({ property:z.string().regex(/^properties\/\d+$/),displayName:z.string() })).default([]) })).default([]),
  nextPageToken:z.string().optional()
});
const siteList=z.object({
  siteEntry:z.array(z.object({ siteUrl:z.string(),permissionLevel:z.string() })).default([])
});
const numberAt = (value?: string) => {
  if (value===undefined || value==='') throw googleFailure(502);
  const parsed=Number(value);
  if (!Number.isFinite(parsed) || parsed<0) throw googleFailure(502);
  return parsed;
};
export function googleClient(options:{ id:string; secret:string; callback:string },fetcher:Fetch=fetch) {
  const headers=(access:string)=>({ Authorization:'Bearer '+access,'Content-Type':'application/json' });
  const grant=(values:Record<string,string>) => request(fetcher,'https://oauth2.googleapis.com/token',token,{
    method:'POST',body:new URLSearchParams({ client_id:options.id,client_secret:options.secret,...values })
  });
  const discoverGA4=async (access:string)=>{
    let cursor='';
    const properties=new Map<string,{id:string;name:string}>();
    for (let page=0;page<20;page++) {
      const query=new URLSearchParams({pageSize:'200'});
      if (cursor) query.set('pageToken',cursor);
      const response=await request(fetcher,'https://analyticsadmin.googleapis.com/v1beta/accountSummaries?'+query,propertyList,{headers:headers(access)});
      for (const account of response.accountSummaries) for (const property of account.propertySummaries) {
        properties.set(property.property,{id:property.property,name:property.displayName});
      }
      if (!response.nextPageToken) return [...properties.values()];
      cursor=response.nextPageToken;
    }
    throw new HttpError(422,'google_property_limit','Google returned too many properties. Use a Google account with fewer properties.');
  };
  const reportGA4=async (access:string,property:string,range:Range)=>{
    if (!/^properties\/\d+$/.test(property)) throw googleFailure(502);
    const run=(metrics:string[],dimension?:string,limit=400)=>request(fetcher,
      'https://analyticsdata.googleapis.com/v1beta/'+property+':runReport',gaReport,{
        method:'POST',headers:headers(access),body:JSON.stringify({
          dateRanges:[{startDate:range.start,endDate:range.end}],metrics:metrics.map(name=>({name})),limit,
          ...(dimension?{dimensions:[{name:dimension}]}:{}),
          ...(dimension==='landingPage'?{orderBys:[{metric:{metricName:'sessions'},desc:true}]}:{})
        })
      });
    const [total,dates,channels,pages,devices]=await Promise.all([
      run(['sessions','activeUsers','engagedSessions','engagementRate','keyEvents']),
      run(['sessions'],'date'),run(['sessions'],'sessionDefaultChannelGroup',100),
      run(['sessions'],'landingPage',25),run(['sessions'],'deviceCategory',10)
    ]);
    const rows=(data:z.infer<typeof gaReport>)=>data.rows.map(row=>({
      label:row.dimensionValues?.[0]?.value??'',sessions:numberAt(row.metricValues[0]?.value)
    }));
    const points=rows(dates).map(row=>{
      const match=/^(\d{4})(\d{2})(\d{2})$/.exec(row.label);
      if (!match) throw googleFailure(502);
      return {date:match.slice(1).join('-'),sessions:row.sessions};
    });
    const values=total.rows[0]?.metricValues;
    return { range,source:'ga4' as const,timezone:total.metadata?.timeZone??null,
      sampledOrLimited:[total,dates,channels,pages,devices].some(item=>item.metadata?.subjectToThresholding||item.metadata?.dataLossFromOtherRow),
      totals:{ sessions:values?numberAt(values[0]?.value):0,activeUsers:values?numberAt(values[1]?.value):0,
        engagedSessions:values?numberAt(values[2]?.value):0,engagementRate:values?numberAt(values[3]?.value):0,
        keyEvents:values?numberAt(values[4]?.value):0 },points,channels:rows(channels),pages:rows(pages),devices:rows(devices) };
  };
  const reportGSC=async (access:string,property:string,range:Range)=>{
    const run=(dimension?:string,rowLimit=400)=>request(fetcher,
      'https://www.googleapis.com/webmasters/v3/sites/'+encodeURIComponent(property)+'/searchAnalytics/query',gscReport,{
        method:'POST',headers:headers(access),body:JSON.stringify({
          startDate:range.start,endDate:range.end,type:'web',dataState:'final',rowLimit,
          ...(dimension?{dimensions:[dimension]}:{})
        })
      });
    const [total,dates,queries,pages]=await Promise.all([run(),run('date'),run('query',25),run('page',25)]);
    return { range,source:'gsc' as const,timezone:'America/Los_Angeles',totals:total.rows[0]??null,
      points:dates.rows,queries:queries.rows,pages:pages.rows };
  };
  return {
    async realtime(access:string,property:string) {
      if (!/^properties\/\d+$/.test(property)) throw googleFailure(502);
      const report=await request(fetcher,'https://analyticsdata.googleapis.com/v1beta/'+property+':runRealtimeReport',gaReport,{
        method:'POST',headers:headers(access),body:JSON.stringify({metrics:[{name:'activeUsers'}]})
      });
      const count=report.rows.length?numberAt(report.rows[0].metricValues[0]?.value):0;
      if (!Number.isInteger(count)||count>2147483647) throw googleFailure(502);
      return count;
    },
    async inspectGA4(access:string,property:string) {
      if (!/^properties\/\d+$/.test(property)) throw googleFailure(502);
      const url='https://analyticsadmin.googleapis.com/v1beta/'+property;
      const metadata=await request(fetcher,url,z.object({name:z.string(),displayName:z.string(),timeZone:z.string()}),{headers:headers(access)});
      const schema=z.object({dataStreams:z.array(z.object({name:z.string(),type:z.string(),
        webStreamData:z.object({defaultUri:z.string().optional()}).optional()})).default([]),nextPageToken:z.string().optional()});
      const streams=[];
      let pageToken='';
      for (let page=0;page<20;page++) {
        const params=new URLSearchParams({pageSize:'200'});
        if (pageToken) params.set('pageToken',pageToken);
        const listing=await request(fetcher,url+'/dataStreams?'+params,schema,{headers:headers(access)});
        streams.push(...listing.dataStreams);
        if (!listing.nextPageToken) return {...metadata,streams};
        pageToken=listing.nextPageToken;
      }
      throw new HttpError(422,'google_stream_limit','Google returned too many data streams to verify this property.');
    },
    authorisation(provider:Grant,state:string,challenge:string) {
      const query=new URLSearchParams({ client_id:options.id,redirect_uri:options.callback,response_type:'code',
        scope:grantScopes(provider).join(' '),state,access_type:'offline',prompt:'consent',
        code_challenge:challenge,code_challenge_method:'S256' });
      return 'https://accounts.google.com/o/oauth2/v2/auth?'+query;
    },
    async exchange(provider:Grant,code:string,verifier:string) {
      const result=await grant({grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:options.callback});
      if (!result.refresh_token || !grantScopes(provider).every(scope=>result.scope?.split(' ').includes(scope))) throw googleFailure(403);
      return result.refresh_token;
    },
    async refresh(value:string) { return grant({grant_type:'refresh_token',refresh_token:value}); },
    async revoke(value:string) {
      let result;
      try {
        result=await fetcher('https://oauth2.googleapis.com/revoke',{
          method:'POST',body:new URLSearchParams({token:value}),signal:AbortSignal.timeout(8000),redirect:'manual'
        });
      } catch { throw googleFailure(503); }
      if (!result.ok) {
        const detail=result.status===400?await result.json().catch(()=>null):null;
        if (detail?.error!=='invalid_token') throw googleFailure(result.status);
      }
    },
    async discover(provider:GoogleProvider,access:string) {
      if (provider==='ga4') return discoverGA4(access);
      const result=await request(fetcher,'https://www.googleapis.com/webmasters/v3/sites',siteList,{headers:headers(access)});
      return result.siteEntry.filter(item=>['siteOwner','siteFullUser','siteRestrictedUser'].includes(item.permissionLevel)).map(item=>({id:item.siteUrl,name:item.siteUrl}));
    },
    async report(provider:GoogleProvider,access:string,property:string,range:Range) {
      return provider==='ga4'?reportGA4(access,property,range):reportGSC(access,property,range);
    }
  };
}
export type GoogleClient = ReturnType<typeof googleClient>;
