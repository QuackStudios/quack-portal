// V4 scorecard. This table is also checked against the supplied criteria fixture.
export const criteria = [
  { key: 'conversion', name: 'Conversion & lead generation', weight: 25, checks: [['next_step', 'Next-step clarity'], ['trust', 'Trust and proof'], ['qualification', 'Qualification fit'], ['objections', 'Decision reassurance']] },
  { key: 'copy', name: 'Copywriting & messaging', weight: 20, checks: [['proposition', 'Value proposition'], ['differentiation', 'Differentiation'], ['benefits', 'Customer outcomes'], ['voice', 'Voice and readability']] },
  { key: 'design', name: 'Design & branding', weight: 15, checks: [['identity', 'Visual identity'], ['hierarchy', 'Hierarchy and legibility'], ['imagery', 'Relevant imagery'], ['consistency', 'Cross-page consistency']] },
  { key: 'ux', name: 'UX & navigation', weight: 15, checks: [['orientation', 'Orientation'], ['mobile', 'Mobile layout'], ['flow', 'Information flow'], ['access', 'Visible access barriers']] },
  { key: 'seo', name: 'SEO fundamentals', weight: 15, checks: [['title', 'Page title'], ['description', 'Meta description'], ['headings', 'Heading structure'], ['links', 'Crawlable links']] }
];

export const auditChapters = [
  ['introduction','Introduction'], ['executive','Executive view'], ['scoring','Scoring evidence'],
  ['evidence','Visual experience'], ['strategy','Brand & messaging'], ['technical','Technical health'], ['roadmap','Your next steps']
];

export const viewNames = { desktop: 'Desktop', mobile: 'Mobile', service: 'Services', contact: 'Contact' };
export const validScore = value => Number.isInteger(value) && value >= 0 && value <= 4;
export function percent(value) {
  if (!Number.isFinite(value) || value < 0 || value > 1) return null;
  const [digits, exponent = '0'] = String(value).split('e');
  return Math.round(Number(digits + 'e' + (Number(exponent) + 2)));
}
export const validRectangle = box => [box.x0, box.y0, box.x1, box.y1].every(n => Number.isInteger(n) && n >= 0 && n <= 1000)
  && box.x1 > box.x0 && box.y1 > box.y0;

export function scoreReport(report) {
  const categories = criteria.map(category => {
    const ratings = category.checks.map(([key]) => report.strategy.rubric[category.key]?.[key]?.score).filter(validScore);
    return { ...category, count: ratings.length, score: ratings.length >= 2
      ? Math.round(25 * ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length) : null };
  });
  categories.push({ key: 'performance', name: 'Performance', weight: 10, score: percent(report.measured_evidence.mobile?.performance) });
  const assessed = categories.filter(category => category.score !== null);
  const weight = assessed.reduce((sum, category) => sum + category.weight, 0);
  const overall = weight ? Math.round(assessed.reduce((sum, category) => sum + category.score * category.weight, 0) / weight) : null;
  const count = categories.reduce((sum, category) => sum + (category.count ?? 0), 0);
  return { categories, weight, overall, count, provisional: count < 20 || weight < 100 };
}

export function band(score) {
  if (score === null) return ['Unassessed', 'neutral'];
  if (score >= 85) return ['Strong', 'strong'];
  if (score >= 70) return ['Good', 'good'];
  if (score >= 50) return ['Opportunity', 'opportunity'];
  return ['Priority review', 'priority'];
}

export function roadmap(report) {
  const items = report.strategy.roadmap;
  const lcp = report.measured_evidence.mobile?.lcp_ms;
  if (report.strategy.show_lcp_advice === false || !(lcp > 4000)) return items;
  return [{
    id: 'mobile-lcp-investigation', priority: 'Now', effort: 'Investigation',
    title: 'Diagnose the mobile loading bottleneck',
    action: 'Inspect the LCP element and its request and render timing. Address the confirmed bottleneck.',
    validation: 'Rerun the mobile Lighthouse test on the same URL and compare the breakdown.',
    limitation: 'The mobile lab LCP was ' + (lcp / 1000).toFixed(2) + ' s. The cause requires investigation.'
  }, ...items];
}

export function imageSource(report, key) {
  const value = report.images?.[key];
  if (report.fixture && typeof value === 'object' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(value.src)) return value.src;
  if (report.fixture && typeof value === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value)) return value;
  if (value && typeof value === 'object' && /^\/api\/orgs\/[\da-f-]{36}\/audits\/[\da-f-]{36}\/(approved|draft)\/images\/[a-z]+\?revision=\d+$/.test(value.src)) return value.src;
  if (value && typeof value === 'object' && /^\/api\/orgs\/[\da-f-]{36}\/audits\/linked\/[\da-f-]{36}\/images\/(desktop|mobile|service|contact)\?revision=\d+$/.test(value.src)) return value.src;
  if (value && typeof value === 'object' && /^\/api\/audit-shares\/[\da-f-]{36}\/images\/(desktop|mobile|service|contact)\?revision=\d+$/.test(value.src)) return value.src;
  return '';
}

export function captureKeys(report) {
  return Object.keys(viewNames).filter(key => imageSource(report, key) && report.strategy.screenshot_reviews[key]
    && (!['service', 'contact'].includes(key) || report.scope[key + '_distinct']));
}

export function referringDomains(offpage) {
  if (!offpage) return [];
  const records = offpage.backlink_records?.length
    ? offpage.backlink_records
    : [...new Set(offpage.domains ?? [])].map(source_domain => ({ source_domain }));
  const quality = {high:3,medium:2,low:1};
  return [...records].sort((a, b) =>
    (quality[b.quality_rating?.toLowerCase()] ?? 0) - (quality[a.quality_rating?.toLowerCase()] ?? 0) ||
    (b.domain_rating ?? -1) - (a.domain_rating ?? -1) ||
    (a.pagerank_rank ?? Infinity) - (b.pagerank_rank ?? Infinity) ||
    (a.harmonic_rank ?? Infinity) - (b.harmonic_rank ?? Infinity) ||
    (b.link_count ?? -1) - (a.link_count ?? -1) ||
    a.source_domain.localeCompare(b.source_domain));
}

export const gradeLabels = ['Severe failure', 'Major weakness', 'Partial execution', 'Strong execution', 'Exceptional execution'];


export const scoreLabel = (score, scale = 100) => score == null ? 'N/A' : score + '/' + scale;

export function gradeTone(score) {
  return !validScore(score) ? 'neutral' : score >= 3 ? 'good' : score === 2 ? 'opportunity' : 'priority';
}

const evidenceClasses = {conversion:'VT', copy:'VT', design:'V', ux:'VTM', seo:'TM'};
const manualClass = {visual:'V',copy:'T',measurement:'M',observation:'V'};
const classNames = {V:'visual evidence',T:'website copy',M:'a measured result'};

export function comparableAuditUrl(value) {
  const parsed = new URL(value);
  return parsed.hostname.replace(/^www\./,'') + parsed.pathname.replace(/\/+$/,'');
}

export function evidenceText(source) {
  return source?.kind === 'T' ? (source.extracted_text ?? []) : source?.kind === 'V' ? (source.visible_text ?? []) :
    source?.kind === 'manual' && source.quotation ? [source.quotation] : [];
}

export function criterionEvidenceIssue(category, key, grade, refs, images) {
  if (!validScore(grade.score)) return '';
  if (!refs.length) return 'Select an existing source or add a manual observation to support this assessed criterion.';
  const required = evidenceClasses[category];
  if (!refs.some(source => required.includes(source.kind === 'manual' ? manualClass[source.evidence_type] : source.kind))) {
    return 'Use ' + [...required].map(type => classNames[type]).join(' or ') + ' to support this criterion.';
  }
  if (key === 'mobile' && !refs.some(source => source.kind === 'V' && source.image_id === 'mobile' ||
      source.kind === 'manual' && source.evidence_type === 'visual' && (source.image_id === 'mobile' || source.url && source.observation))) {
    return 'Select the mobile capture or add a manually sourced visual observation about the mobile layout.';
  }
  if (key === 'consistency') {
    const urls = refs.flatMap(source => source.kind === 'V' ? [images[source.image_id]?.final_url] :
      source.kind === 'manual' && source.evidence_type === 'visual' ? [source.url,source.secondary_url] : []);
    const pages = new Set(urls.flatMap(url => {
      try { return url ? [comparableAuditUrl(url)] : []; } catch { return []; }
    }));
    if (pages.size < 2) return 'Link visual evidence from two distinct pages to assess cross-page consistency.';
  }
  if (['proposition','differentiation','benefits','voice'].includes(key) && !grade.quotes?.length) {
    return 'Add an exact quotation from a linked source to support this copywriting score.';
  }
  return '';
}
