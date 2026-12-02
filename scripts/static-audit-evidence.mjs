import { Resolver } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP, SocketAddress } from 'node:net';
import { pathToFileURL } from 'node:url';

const excludedV4 = new BlockList();
const excludedV6 = new BlockList();
const globalV6 = new BlockList();
// Conservatively exclude special-purpose ranges, including translation and tunnelling.
for (const range of ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16',
  '172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.31.196.0/24','192.52.193.0/24','192.88.99.0/24',
  '192.168.0.0/16','192.175.48.0/24','198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/3']) {
  const [ip, size] = range.split('/');
  excludedV4.addSubnet(ip, Number(size), 'ipv4');
}
for (const range of ['2001::/23','2001:db8::/32','2002::/16','2620:4f:8000::/48','3fff::/20']) {
  const [ip, size] = range.split('/');
  excludedV6.addSubnet(ip, Number(size), 'ipv6');
}
globalV6.addSubnet('2000::', 3, 'ipv6');

export function isPublicEvidenceAddress(ip) {
  switch (isIP(ip)) {
    case 4: return !excludedV4.check(ip, 'ipv4');
    case 6: return !ip.includes('%') && globalV6.check(ip, 'ipv6') && !excludedV6.check(ip, 'ipv6');
    default: return false;
  }
}

async function resolveHost(host, signal) {
  const resolver = new Resolver({timeout:1500, tries:1});
  const cancel = () => resolver.cancel();
  signal.throwIfAborted();
  signal.addEventListener('abort', cancel, {once:true});
  const query = lookup => lookup(host + '.').catch(error => {
    if (error.code === 'ENODATA') return [];
    throw error;
  });
  try {
    const answers = await Promise.all([query(resolver.resolve4.bind(resolver)), query(resolver.resolve6.bind(resolver))]);
    return answers.flat();
  } finally {
    signal.removeEventListener('abort', cancel);
    resolver.cancel();
  }
}

const maxBody = 1024 * 1024;
const redirectCodes = new Set([301,302,303,307,308]);
export function evidenceTargetUrl(value, base) {
  const url = new URL(value, base);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.href.length > 2048 ||
      !/^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z][a-z\d-]{1,62}$/.test(url.hostname) ||
      /\.(?:localhost|local|internal|test|invalid|example|onion)$/.test(url.hostname)) throw new Error('Unsupported evidence URL');
  url.hash = '';
  return url;
}

export async function publicEvidenceAddresses(host, signal, resolve = resolveHost) {
  const addresses = await resolve(host, signal);
  if (!addresses.length || !addresses.every(isPublicEvidenceAddress)) throw new Error('Non-public evidence destination');
  return addresses;
}

export function matchesEvidencePeer(address, peer) {
  const family = isIP(address);
  if (!family || !peer || isIP(peer) !== family) return false;
  const socketFamily = family === 4 ? 'ipv4' : 'ipv6';
  const normalise = ip => new SocketAddress({address:ip, family:socketFamily}).address;
  return normalise(peer) === normalise(address);
}

function pinnedGet(url, address, signal) {
  const family = isIP(address);
  return new Promise((resolve, reject) => {
    // Only a literal IP is passed to the dialler. The original hostname is used for Host, SNI and certificate verification.
    const outgoing = request({hostname:address, port:443, family, servername:url.hostname, rejectUnauthorized:true,
      path:url.pathname+url.search, agent:false, signal,
      headers:{Host:url.hostname, Accept:'text/html', 'Accept-Encoding':'identity', 'User-Agent':'QuackStudiosAudit/1.0'}}, async response => {
      try {
        const peer = response.socket.remoteAddress;
        if (!matchesEvidencePeer(address,peer)) throw new Error('Unexpected evidence connection peer');
        if (redirectCodes.has(response.statusCode)) {
          response.destroy();
          if (!response.headers.location) throw new Error('Missing evidence redirect location');
          resolve({location:response.headers.location, peer});
          return;
        }
        if (response.statusCode !== 200 || !/^text\/html(?:\s*;|$)/i.test(response.headers['content-type'] ?? '') ||
            !/^(?:identity)?$/i.test(response.headers['content-encoding'] ?? '') ||
            Number(response.headers['content-length']) > maxBody) throw new Error('Unsupported evidence response');
        let size = 0;
        const chunks = [];
        for await (const chunk of response) {
          size += chunk.length;
          if (size > maxBody) throw new Error('Evidence body limit exceeded');
          chunks.push(chunk);
        }
        resolve({html:Buffer.concat(chunks).toString('utf8'), peer});
      } catch (error) {
        response.destroy();
        reject(error);
      }
    });
    outgoing.once('error', reject);
    outgoing.end();
  });
}

export async function collectStaticAuditEvidence(value, {resolve = resolveHost, get = pinnedGet} = {}) {
  const signal = AbortSignal.timeout(12000);
  let url = evidenceTargetUrl(value);
  const connections = [];
  for (let hop = 0; hop <= 3; hop++) {
    const addresses = await publicEvidenceAddresses(url.hostname,signal,resolve);
    const response = await get(url, addresses[0], signal);
    connections.push({hostname:url.hostname, address:response.peer});
    if (response.location === undefined) return {source:'static_html', finalUrl:url.href, html:response.html, connections,
      unavailable:['rendered_screenshots','live_performance','browser_subresources']};
    if (hop === 3) break;
    url = evidenceTargetUrl(response.location, url);
  }
  throw new Error('Evidence redirect limit exceeded');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { console.log(JSON.stringify(await collectStaticAuditEvidence(process.argv[2]))); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
