import { percent } from './audit-model.mjs';

export const lighthouseCategories = {
  performance:['Performance','How efficiently the tested page loads and responds.'],
  accessibility:['Accessibility','How the page performs on automated accessibility checks. A full accessibility assessment requires manual checks.'],
  best_practices:['Best practices','How the tested page follows selected web development and security practices.'],
  seo:['SEO','How the page performs on selected technical and on-page search checks. Search rankings depend on additional factors.']
};

const good = ['Good','good'];
const moderate = ['Needs improvement','opportunity'];
const poor = ['Poor','priority'];
const unavailable = {value:'N/A',status:'Unavailable',tone:'neutral'};
const measured = (value,[status,tone]) => ({value,status,tone});

export function lighthouseScore(fraction) {
  const score = percent(fraction);
  return score === null ? unavailable : measured(score + '/100',score >= 90 ? good : score >= 50 ? moderate : poor);
}

export const labMetrics = {
  lcp_ms:['Largest Contentful Paint (LCP)','Time until the main visible content loads.',[2500,4000],'seconds'],
  fcp_ms:['First Contentful Paint (FCP)','Time until the first text or image appears.',[1800,3000],'seconds'],
  tbt_ms:['Total Blocking Time (TBT)','Time when long tasks delay responsiveness during the lab test.',{mobile:[200,600],desktop:[150,350]},'ms'],
  cls:['Cumulative Layout Shift (CLS)','How much visible content shifts during loading.',[0.1,0.25],''],
  speed_index_ms:['Speed Index','How quickly visible content fills the page during the lab test.',{mobile:[3400,5800],desktop:[1300,2300]},'seconds'],
  tti_ms:['Time to Interactive (TTI)','A historical Lighthouse estimate of when the page becomes reliably interactive.',null,'seconds']
};

export function labValue(key,value,device) {
  if (!Number.isFinite(value) || value < 0) return unavailable;
  const [, , benchmarks,unit] = labMetrics[key];
  const thresholds = Array.isArray(benchmarks) ? benchmarks : benchmarks?.[device];
  const result = unit === 'seconds' ? (value/1000).toFixed(2) + ' s' :
    unit === 'ms' ? Math.round(value) + ' ms' : String(value);
  return thresholds ? measured(result,value <= thresholds[0] ? good : value <= thresholds[1] ? moderate : poor) :
    measured(result,['Historical lab metric','neutral']);
}

export function indexScore(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100 ? value + '/100' : 'N/A';
}

export function authorityBand(value) {
  if (!Number.isFinite(value) || value < 0 || value > 100) return null;
  if (value >= 70) return ['Exceptional','good'];
  if (value >= 50) return ['Excellent','good'];
  if (value >= 30) return ['Strong','good'];
  if (value >= 10) return ['Good','neutral'];
  return ['Low','opportunity'];
}

export function spamBand(risk) {
  if (!risk) return null;
  const label = risk.toLowerCase();
  const tone = ['very low','low'].includes(label) ? 'good' :
    ['moderate','medium'].includes(label) ? 'opportunity' :
    ['high','very high'].includes(label) ? 'priority' : 'neutral';
  return [risk + ' risk',tone];
}
