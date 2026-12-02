import { createHash } from 'node:crypto';
import { z } from 'zod';
import { criteria, validRectangle, viewNames } from '../src/audit-model.mjs';
import { HttpError, text, uuid } from './core.js';

const brief = text(1000);
const prose = text(3500);
const identifier = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const view = z.enum(['desktop','mobile','service','contact']);
const timestamp = z.iso.datetime({offset:true});
const url = z.url({protocol:/^https?$/}).max(1500).refine(value => {
  const parsed = new URL(value);
  return !parsed.username && !parsed.password && !parsed.hash;
});
const priority = z.enum(['Now','Next','Later']);
const evidenceIds = z.array(identifier).min(1).max(12);
const exactQuotes = z.array(z.strictObject({evidence_id:identifier,text:brief})).max(8).default([]);
const finding = z.strictObject({
  id: identifier, label: brief, target_type: z.enum(['element','region','whole_viewport']), domain: brief,
  evidence_ids: evidenceIds, quotes: exactQuotes, observation: prose, significance: prose, recommendation: prose,
  rationale: prose, validation: prose, priority, effort: brief, limitation: prose
});
const grades = z.strictObject({ score:z.number().int().min(0).max(4).nullable(), evidence:brief,
  evidence_ids:z.array(identifier).max(12), quotes:exactQuotes });
const rubric = z.strictObject(Object.fromEntries(criteria.map(category => [category.key,
  z.strictObject(Object.fromEntries(category.checks.map(([key]) => [key, grades])))])));
const box = z.strictObject({
  image_id:view, finding_id:identifier, image_hash:hash, verification:z.literal('verified'),
  x0:z.number().int(), y0:z.number().int(), x1:z.number().int(), y1:z.number().int()
}).refine(validRectangle);
const screenshotReview = z.strictObject({
  url, observation:prose, significance:prose, action:prose, evidence_ids:evidenceIds,
  findings:z.array(finding).max(12)
});
const strategy = z.strictObject({
  executive_summary:prose, strength:brief, opportunity:brief, rubric,
  screenshot_reviews:z.partialRecord(view,screenshotReview),
  reviewed_annotations:z.array(box).max(48),
  roadmap:z.array(z.strictObject({
    id:identifier, priority, effort:brief, title:brief, action:prose, validation:prose,
    rationale:prose, limitation:prose, evidence_ids:evidenceIds
  })).max(20),
  limitations:z.array(prose).min(1).max(16)
});
const insight = z.strictObject({
  id:identifier, domain:brief, title:brief, analysis:prose, action:prose, validation:prose, rationale:prose,
  limitation:prose, priority, effort:brief, evidence_ids:evidenceIds, quotes:exactQuotes
});
const marketing = z.strictObject({
  rewrites:z.array(z.strictObject({element:brief,existing:prose,suggested:prose,reason:prose,evidence_id:identifier})).max(3),
  journey:prose.nullable()
});
const dimensions = z.number().int().min(1).max(16000);
const imageMeta = z.strictObject({
  sha256:hash, width:dimensions, height:dimensions, url, final_url:url, captured_at:timestamp,
  viewport_width:dimensions, viewport_height:dimensions, dpr:z.number().positive().max(8),
  http_status:z.number().int().min(200).max(299)
}).refine(meta => meta.width * meta.height <= 32_000_000);
const status = z.enum(['available','unavailable','blocked','failed']);
const fraction = z.number().min(0).max(1).nullable();
const duration = z.number().min(0).max(3_600_000).nullable();
const labs = z.strictObject({
  url, measured_at:timestamp, status, performance:fraction, accessibility:fraction,
  best_practices:fraction, seo:fraction, lcp_ms:duration, fcp_ms:duration, tbt_ms:duration,
  cls:z.number().min(0).max(100).nullable()
}).refine(result => result.status === 'available' ||
  [result.performance,result.accessibility,result.best_practices,result.seo,result.lcp_ms,result.fcp_ms,result.tbt_ms,result.cls].every(value => value === null));
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable();
const index = z.strictObject({
  url, measured_at:timestamp, status, coverage:brief, http_status:z.number().int().min(100).max(599).nullable(),
  total_links:count, referring_domains:count, authority_score:z.number().min(0).max(100).nullable(),
  spam_score:z.number().min(0).max(100).nullable(), domains:z.array(z.string().toLowerCase().regex(/^[a-z0-9.-]{1,253}$/)).max(30)
}).refine(result => result.status === 'available' ? result.http_status !== null && result.http_status >= 200 && result.http_status <= 299 :
  [result.total_links,result.referring_domains,result.authority_score,result.spam_score].every(value => value === null) && !result.domains.length);

const evidence = z.discriminatedUnion('kind', [
  z.strictObject({id:identifier, kind:z.literal('V'), label:brief, image_id:view, visible_text:z.array(prose).max(100)}),
  z.strictObject({id:identifier, kind:z.literal('T'), label:brief, url, extracted_text:z.array(prose).min(1).max(100)}),
  z.strictObject({id:identifier, kind:z.literal('M'), label:brief, provider:z.enum(['PageSpeed','Crawly']), url, measured_at:timestamp,
    diagnostic:z.enum(['mobile','desktop','offpage']), detail:brief})
]);
const reportSchema = z.strictObject({
  audit_id:uuid, report_version:z.literal('quack-audit-v1'), methodology:z.literal('V4'),
  audit_date:z.iso.date(), client_name:brief, website_url:url,
  scope:z.strictObject({
    service_distinct:z.boolean(), contact_distinct:z.boolean(),
    context:z.strictObject({business:brief,offer:brief,audience:brief,stage:brief,goal:brief,positioning:brief,source:z.enum(['supplied','working assumption'])})
  }),
  strategy, consultant_insights:z.array(insight).max(20), marketing,
  measured_evidence:z.strictObject({mobile:labs,desktop:labs,offpage:index}),
  images:z.partialRecord(view,imageMeta), evidence:z.array(evidence).max(140)
});
type Report = z.infer<typeof reportSchema>;
type ImageView = z.infer<typeof view>;
type Evidence = z.infer<typeof evidence>;
type Grade = z.infer<typeof grades>;

export const edits = z.strictObject({
  revision:z.number().int().positive(), strategy, consultant_insights:z.array(insight).max(20), marketing
});
export const delivery = z.discriminatedUnion('status', [
  z.strictObject({status:z.literal('failed'), failure_stage:z.enum(['Firecrawl','PageSpeed','Crawly','Gemini','validation','delivery'])}),
  z.strictObject({status:z.literal('draft'), report:reportSchema, image_bytes:z.partialRecord(view,
    z.string().min(60).max(2_933_336).regex(/^[A-Za-z0-9+/]+={0,2}$/))})
]);

const needed: Record<string, string> = {conversion:'VT', copy:'VT', design:'V', ux:'VTM', seo:'TM'};

function reject(message: string): never {
  throw new HttpError(422, 'audit_evidence_invalid', message);
}

function comparableUrl(value: string) {
  const parsed = new URL(value);
  return parsed.hostname.replace(/^www\./,'') + parsed.pathname.replace(/\/+$/,'');
}
function normalise(text: string) { return text.toLowerCase().trim().replace(/\s+/g,' '); }

export function validateReport(report: Report) {
  const captures = Object.entries(report.images) as [ImageView, z.infer<typeof imageMeta>][];
  const known = new Map<string, Evidence>();
  for (const source of report.evidence) {
    if (known.has(source.id)) reject('Evidence IDs must be unique.');
    known.set(source.id, source);
    if (source.kind === 'V' && !report.images[source.image_id]) reject('Evidence ' + source.id + ' references an unavailable capture.');
    if (source.kind === 'M') {
      const measured = report.measured_evidence[source.diagnostic];
      if (measured.status !== 'available' || source.url !== measured.url || source.measured_at !== measured.measured_at ||
        (source.diagnostic === 'offpage') !== (source.provider === 'Crawly')) reject('Evidence ' + source.id + ' has no matching provider result.');
    }
  }
  function sources(ids: string[], description: string) {
    if (new Set(ids).size !== ids.length) reject(description + ' repeats an evidence ID.');
    return ids.map(id => known.get(id) ?? reject(description + ' references unknown evidence ' + id + '.'));
  }
  function quote(id: string, text: string, label: string) {
    const item = known.get(id);
    const source = item?.kind === 'T' ? item.extracted_text : item?.kind === 'V' ? item.visible_text : [];
    if (!source.some(line => line.includes(text))) reject(label + ' contains a quote that does not match its source.');
  }
  const quotes = (record: {quotes: {evidence_id:string,text:string}[], evidence_ids:string[]}, label: string) => {
    for (const item of record.quotes) {
      if (!record.evidence_ids.includes(item.evidence_id)) reject(label + ' contains a quote from an unlinked source.');
      quote(item.evidence_id, item.text, label);
    }
  };
  const catalogue = report.strategy.rubric as Record<string, Record<string, Grade>>;
  for (const category of criteria) for (const [key, label] of category.checks) {
    const grade = catalogue[category.key][key];
    const refs = sources(grade.evidence_ids, label);
    quotes(grade,label);
    if (grade.score === null) continue;
    if (!refs.some(source => needed[category.key].includes(source.kind))) reject(label + ' needs evidence of the appropriate class.');
    if (key === 'mobile' && !refs.some(source => source.kind === 'V' && source.image_id === 'mobile')) reject(label + ' needs the mobile capture.');
    if (key === 'consistency' && new Set(refs.flatMap(source => source.kind === 'V'
      ? [comparableUrl(report.images[source.image_id]!.final_url)] : [])).size < 2) reject(label + ' needs two distinct captured pages.');
    if (['proposition','differentiation','benefits','voice'].includes(key) && !grade.quotes.length) reject(label + ' needs exact source wording.');
  }
  const allIds = new Set<string>(['mobile-lcp-investigation']);
  const duplicateActions = new Set<string>();
  function recommendation(id: string, action: string) {
    if (allIds.has(id)) reject('Recommendation IDs must be unique.');
    allIds.add(id);
    const comparison = normalise(action);
    if (duplicateActions.has(comparison)) reject('Merge duplicate recommendations before approval.');
    duplicateActions.add(comparison);
  }
  const targets = new Map<string, {image:ImageView,target:string}>();
  const pageUrls = new Set([comparableUrl(report.website_url)]);
  for (const [key, image] of captures) {
    if (['desktop','mobile'].includes(key)) pageUrls.add(comparableUrl(image.final_url));
  }
  for (const [key, image] of captures) {
    const review = report.strategy.screenshot_reviews[key] ?? reject('Each capture requires a written review.');
    if (review.url !== image.final_url) reject('Screenshot review URL does not match the capture.');
    if (key === 'service' || key === 'contact') {
      const route = comparableUrl(image.final_url);
      if (!report.scope[key + '_distinct' as 'service_distinct' | 'contact_distinct'] || pageUrls.has(route)) reject('Secondary captures must be distinct pages.');
      pageUrls.add(route);
    }
    const hasView = (ids: string[], label: string) => {
      if (!sources(ids,label).some(source => source.kind === 'V' && source.image_id === key)) reject(label + ' must reference its own capture.');
    };
    hasView(review.evidence_ids, 'Screenshot review');
    for (const item of review.findings) {
      recommendation(item.id,item.recommendation);
      hasView(item.evidence_ids,item.label);
      quotes(item,item.label);
      targets.set(item.id,{image:key,target:item.target_type});
    }
  }
  if (Object.keys(report.strategy.screenshot_reviews).length !== captures.length) reject('A screenshot review references a missing capture.');
  const marked = new Set<string>();
  for (const item of report.strategy.reviewed_annotations) {
    const target = targets.get(item.finding_id);
    if (!target || target.image !== item.image_id || target.target === 'whole_viewport' || marked.has(item.finding_id)
      || report.images[item.image_id]?.sha256 !== item.image_hash) reject('A box does not match the finding and original capture.');
    marked.add(item.finding_id);
  }
  for (const item of [...report.consultant_insights,...report.strategy.roadmap]) {
    recommendation(item.id,item.action);
    sources(item.evidence_ids,item.title);
  }
  for (const item of report.consultant_insights) quotes(item,item.title);
  for (const rewrite of report.marketing.rewrites) quote(rewrite.evidence_id,rewrite.existing,rewrite.element);
  report.measured_evidence.offpage.domains = [...new Set(report.measured_evidence.offpage.domains)].slice(0,5);
  return report;
}

function pngDimensions(bytes: Buffer) {
  if (bytes.length < 45 || !bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) ||
    bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii',12,16) !== 'IHDR') return null;
  let offset = 8;
  let data = false;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const next = offset + length + 12;
    if (next > bytes.length) return null;
    const chunk = bytes.toString('ascii',offset + 4,offset + 8);
    if (chunk === 'IDAT') data = true;
    if (chunk === 'IEND') return data && length === 0 && next === bytes.length
      ? { width:bytes.readUInt32BE(16), height:bytes.readUInt32BE(20) } : null;
    offset = next;
  }
  return null;
}

export function deliveryImages(report: Report, supplied: Partial<Record<ImageView,string>>) {
  if (Object.keys(supplied).length !== Object.keys(report.images).length) reject('Each capture must include the original PNG bytes.');
  return Object.entries(supplied).map(([key, encoded]) => {
    const image = report.images[key as ImageView];
    const bytes = Buffer.from(encoded,'base64');
    const dimensions = pngDimensions(bytes);
    if (!image || bytes.length > 2_200_000 || !dimensions || dimensions.width !== image.width || dimensions.height !== image.height ||
      createHash('sha256').update(bytes).digest('hex') !== image.sha256) reject('Screenshot ' + key + ' does not match its PNG dimensions and hash.');
    return { key, sha256:image.sha256, bytes };
  });
}

export function parseReport(value: unknown) {
  const parsed = reportSchema.safeParse(value);
  if (!parsed.success) {
    const path = parsed.error.issues[0]?.path.join('.') || 'report';
    throw new HttpError(422,'audit_contract_invalid','Check the audit data at ' + path + '.');
  }
  return validateReport(parsed.data);
}

export function clientReport(report: Report, path: string, revision: number) {
  const images = Object.fromEntries(Object.entries(report.images).map(([key, image]) =>
    [key, {...image, src:path + '/images/' + key + '?revision=' + revision}]));
  const evidence = report.evidence.map(({id,kind,label}) => ({id,kind,label}));
  return {...report,images,evidence};
}
