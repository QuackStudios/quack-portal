import assert from 'node:assert/strict';
import test from 'node:test';
import { collectStaticAuditEvidence, isPublicEvidenceAddress } from '../scripts/static-audit-evidence.mjs';

test('evidence addresses allow ordinary IPv4 and IPv6 and reject special-use networks', () => {
  for (const address of ['8.8.8.8','2606:4700::1111']) assert.equal(isPublicEvidenceAddress(address),true);
  for (const address of ['127.0.0.1','10.1.0.1','100.64.0.1','169.254.0.1','192.0.2.1','198.18.0.1','224.0.0.1',
    '::1','::ffff:8.8.8.8','64:ff9b::808:808','fc00::1','fe80::1','2001:db8::1','2002::1','3fff::1']) {
    assert.equal(isPublicEvidenceAddress(address),false,address);
  }
});

test('each evidence redirect resolves again and uses only the approved literal address', async () => {
  const seen=[];
  const result=await collectStaticAuditEvidence('https://audit.example.com/',{
    resolve:async host=>host==='audit.example.com'?['8.8.8.8']:['2606:4700::1111'],
    get:async(url,address)=>{
      seen.push([url.hostname,address]);
      return seen.length===1?{peer:address,location:'https://www.example.com/home'}:
        {peer:address,html:'<html><img src="https://asset.example.com/image.png"></html>'};
    }
  });
  assert.deepEqual(seen,[['audit.example.com','8.8.8.8'],['www.example.com','2606:4700::1111']]);
  assert.equal(result.finalUrl,'https://www.example.com/home');
  assert.deepEqual(result.unavailable,['rendered_screenshots','live_performance','browser_subresources']);
});

test('non-public DNS answers prevent every affected connection',async()=>{
  let resolves=0;
  let connections=0;
  await assert.rejects(collectStaticAuditEvidence('https://audit.example.com/',{
    resolve:async()=>++resolves===1?['8.8.8.8']:['8.8.8.8','fc00::1'],
    get:async(_url,address)=>{
      connections++;
      return {peer:address,location:'/another-page'};
    }
  }),/Non-public evidence destination/);
  assert.equal(resolves,2);
  assert.equal(connections,1);
});
