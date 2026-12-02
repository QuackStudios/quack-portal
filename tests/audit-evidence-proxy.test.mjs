import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import test from 'node:test';
import { startEvidenceProxy } from '../scripts/audit-evidence-proxy.mjs';
import { launchEvidenceBrowser } from '../scripts/browser-audit-evidence.mjs';

function connect(proxyUrl, path) {
  return new Promise((resolve,reject) => {
    const requestProxy = request(proxyUrl,{method:'CONNECT',path});
    requestProxy.once('connect', (response,socket) => { socket.destroy(); resolve(response.statusCode); });
    requestProxy.once('error',reject);
    requestProxy.end();
  });
}

test('evidence proxy rejects IP literals, other ports and mixed public and private DNS', async t => {
  const hosts=[];
  const proxy=await startEvidenceProxy({resolve:async host=>{
    hosts.push(host);
    return ['8.8.8.8','fd00::1'];
  }});
  t.after(()=>proxy.close());
  assert.equal(await connect(proxy.url,'127.0.0.1:443'),403);
  assert.equal(await connect(proxy.url,'audit.example.com:444'),403);
  assert.equal(await connect(proxy.url,'audit.example.com:443'),403);
  assert.deepEqual(hosts,['audit.example.com']);
  assert.deepEqual(proxy.connections,[]);
});

test('browser image, script and frame requests must pass the evidence proxy', {skip:!process.env.PLAYWRIGHT_BROWSER}, async t => {
  const proxy=await startEvidenceProxy({resolve:async()=>['fd00::1']});
  t.after(()=>proxy.close());
  const browser=await launchEvidenceBrowser(proxy.url);
  t.after(()=>browser.close());
  let localRequests=0;
  const canary=createServer((_request,response)=>{localRequests++;response.end('local');});
  canary.listen(0,'127.0.0.1');
  await once(canary,'listening');
  t.after(()=>new Promise(resolve=>canary.close(resolve)));
  const page=await browser.newPage();
  await page.setContent(`<img src="https://image.example.com/test.png">
    <script src="https://script.example.com/test.js"></script>
    <iframe src="https://frame.example.com/test"></iframe>
    <img src="http://127.0.0.1:${canary.address().port}/local.png">`,{waitUntil:'load',timeout:10000});
  for (const hostname of ['image.example.com','script.example.com','frame.example.com']) {
    assert.ok(proxy.denied.includes(hostname),hostname);
  }
  assert.deepEqual(proxy.connections,[]);
  assert.equal(localRequests,0);
});
