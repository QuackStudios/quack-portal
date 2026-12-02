import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { readLocalEnv } from './hosted-dev-config.mjs';

const organisation = 'd3e56094-f160-49fb-b9c5-8b4de3bfe11b';
const website = '6221487e-0d34-4968-aed7-ea31c5854186';
const fixture = 'e3e90a40-0738-480a-8760-6dfb770d539b';
const range = '?start=2026-10-24&end=2026-11-22';
const base = '/api/orgs/' + organisation;
const publicForm = '/api/forms/' + website + '/submissions';
let stage = 'load the staging configuration', browser, origin;
const sessions = [];

function requireResult(ok, message) {
  if (!ok) throw new Error(message);
}

async function response(request, url, status, options) {
  const result = await request(url, { timeout: 15000, maxRedirects: 0, ...options });
  const expected = Array.isArray(status) ? status : [status];
  requireResult(expected.includes(result.status()), 'Unexpected HTTP status ' + result.status() + '.');
  return result;
}

try {
  const settings = JSON.parse(await readFile(new URL('../wrangler.staging.jsonc', import.meta.url), 'utf8'));
  origin = settings.vars?.PORTAL_ORIGIN;
  requireResult(/^https:\/\/quack-portal-staging\.[a-z0-9-]+\.workers\.dev$/.test(origin), 'Invalid staging origin.');
  const identities = await readLocalEnv('.env.supabase-smoke');
  const websiteEnv = await readLocalEnv('.env.website-quack-studios');
  requireResult(websiteEnv.QUACK_WEBSITE_ID === website && /^[a-f0-9]{64}$/i.test(websiteEnv.QUACK_SIGNING_KEY ?? ''), 'Wrong website signing configuration.');
  browser = await chromium.launch({ channel: 'chrome' });
  const guest = await browser.newContext();

  stage = 'check public HTTPS, readiness, unauthenticated access and OAuth callback';
  for (const [path,status] of [['/healthz',200],['/readyz',200],['/app.mjs',200],['/demo.mjs',404],['/api/me',401]]) {
    await response(guest.request.get.bind(guest.request), origin + path, status);
  }
  const callback = await response(guest.request.get.bind(guest.request), origin + '/api/google/callback?error=access_denied', 303);
  requireResult(callback.headers().location === origin + '/#google-error', 'OAuth callback returned the wrong origin.');

  stage = 'sign in to staging as the current agency administrator';
  const agency = await browser.newContext();
  sessions.push(agency);
  const page = await agency.newPage();
  await page.goto(origin);
  await page.getByLabel('Email', { exact: true }).fill(identities.QUACK_DEV_AGENCY_EMAIL);
  await page.getByLabel('Password', { exact: true }).fill(identities.QUACK_DEV_AGENCY_PASSWORD);
  const signIn = page.waitForResponse(result => result.url() === origin + '/api/auth/sign-in');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  requireResult((await signIn).status() === 204, 'Agency sign-in was rejected.');
  const cookies = await agency.cookies();
  requireResult(cookies.some(item => item.name === '__Host-quack_access' && item.secure && item.httpOnly && item.sameSite === 'Strict'), 'Secure Auth cookie missing.');
  const get = (path,status=200) => response(agency.request.get.bind(agency.request), origin + path, status);
  const account = await (await get('/api/me')).json();
  requireResult(account.agency === 'agency_admin' && account.organisations.some(item => item.id === organisation), 'Agency workspace access was not verified.');

  stage = 'verify the existing agency Google grant and cached reports';
  const grant = await (await get(base + '/agency-google')).json();
  const data = await (await get(base + '/reports' + range)).json();
  requireResult(grant.configured && grant.connectedAt && ['ga4','gsc'].every(provider => data.reports.some(report => report.provider === provider)), 'Google grant or reports were unavailable.');
  stage = 'refresh the existing Google grant and discover the real GA4 and Search Console properties';
  for (const [provider, property] of [['ga4','properties/461068225'], ['gsc','sc-domain:quackstudios.com.au']]) {
    const properties = await (await get(base + '/agency-google/' + provider + '/properties')).json();
    requireResult(properties.some(item => item.id === property), 'The verified Google property was unavailable.');
  }

  stage = 'alternate agency and test-member requests through Hyperdrive';
  const member = await browser.newContext();
  sessions.push(member);
  const memberPost = member.request.post.bind(member.request);
  const memberGet = member.request.get.bind(member.request);
  await response(memberPost, origin + '/api/auth/sign-in', 204, {
    headers: { origin }, data: { email: identities.QUACK_DEV_MEMBER_B_EMAIL, password: identities.QUACK_DEV_MEMBER_B_PASSWORD }
  });
  await response(memberGet, origin + '/api/orgs/' + fixture + '/workspace', 200);
  for (let round = 0; round < 3; round++) {
    await Promise.all([get(base + '/reports' + range),
      response(memberGet, origin + base + '/reports' + range, 403),
      response(memberGet, origin + base + '/workspace', 403),
      response(memberGet, origin + base + '/agency-google', 403)]);
  }

  const payload = { formId: 'quack-contact-external-test', submissionId: 'cloudflare-staging-2026-11-23-verification',
    name: 'Synthetic Cloudflare staging test', email: 'staging-test@example.invalid',
    phone: '0400 000 123', company: 'Café Staging Test', message: 'Synthetic verification for the suburb of West End.' };
  const deliver = async (data, status, valid = true) => {
    const body = JSON.stringify(data);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = valid ? createHmac('sha256', Buffer.from(websiteEnv.QUACK_SIGNING_KEY, 'hex'))
      .update(timestamp + '.' + website + '.', 'utf8').update(body, 'utf8').digest('hex') : '0'.repeat(64);
    return response(guest.request.post.bind(guest.request), origin + publicForm, status, { data: body,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Quack-Timestamp': timestamp, 'X-Quack-Signature': signature } });
  };

  stage = 'reject an invalid external signature';
  await deliver(payload, 401, false);
  if (process.argv.includes('--signed-test')) {
    stage = 'accept, deduplicate and persist a single labelled external test';
    const accepted = await deliver(payload, [200,201]);
    const receipt = await accepted.json();
    const replay = await (await deliver(payload, 200)).json();
    requireResult(receipt.duplicate === (accepted.status() === 200) && receipt.id === replay.id && replay.duplicate === true,
      'Deduplication returned an unexpected receipt.');
    await deliver({ ...payload, company: 'Changed synthetic company' }, 409);
    const leadPath = base + '/enquiries/' + receipt.id;
    const lead = await (await get(leadPath)).json();
    requireResult(lead.company === payload.company && lead.phone === payload.phone && lead.websiteId === website, 'Persisted form fields did not match.');
    await response(memberGet, origin + leadPath, 403);
    if (lead.status !== 'Spam') {
      await response(agency.request.patch.bind(agency.request), origin + leadPath, 200, { headers: { origin }, data: { status: 'Spam' } });
    }
    console.log('External enquiry HTTP ' + accepted.status() + ', identical retry HTTP 200, conflicting retry HTTP 409. The labelled enquiry is excluded from reporting as Spam.');
  }

  stage = 'verify HTTPS sign-out';
  await response(agency.request.post.bind(agency.request), origin + '/api/auth/sign-out', 204, { headers: { origin } });
  await get('/api/me',401);
  console.log('Cloudflare staging health, Supabase Auth, secure cookies, tenant denial, Google snapshots, callback and signature checks passed.');
} catch (error) {
  const safe = /^(?:Unexpected HTTP status \d{3}\.|[A-Za-z -]+(?:was not verified|was rejected|missing|unavailable)\.)$/.test(error?.message ?? '') ? ' ' + error.message : '';
  console.error('Staging check failed at ' + stage + '.' + safe);
  process.exitCode = 1;
} finally {
  await Promise.allSettled(sessions.map(session => session.request.post(origin + '/api/auth/sign-out', { headers: { origin } })));
  await browser?.close();
}
