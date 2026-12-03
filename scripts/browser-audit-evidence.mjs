import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { startEvidenceProxy } from './audit-evidence-proxy.mjs';

export function launchEvidenceBrowser(proxyUrl) {
  const executablePath = process.env.PLAYWRIGHT_BROWSER === 'bundled' ? undefined : process.env.PLAYWRIGHT_BROWSER;
  return chromium.launch({executablePath, chromiumSandbox:true, proxy:{server:proxyUrl},
    args:['--proxy-bypass-list=<-loopback>','--disable-quic',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp']});
}

async function captureOwnedPage(viewport) {
  const proxy = await startEvidenceProxy();
  let browser;
  try {
    browser = await launchEvidenceBrowser(proxy.url);
    const context = await browser.newContext({viewport,serviceWorkers:'block',acceptDownloads:false});
    await context.routeWebSocket('**/*',socket=>socket.close());
    await context.route('**/*',route=>['GET','HEAD'].includes(route.request().method())?route.continue():route.abort());
    const page = await context.newPage();
    const result = await page.goto('https://www.quackstudios.com.au/website-audit',{waitUntil:'load',timeout:25000});
    if (!result?.ok() || page.url()!=='https://quackstudios.com.au/website-audit/') throw new Error('Owned page preview failed');
    await page.getByRole('heading',{level:1}).waitFor({state:'visible',timeout:4000});
    const png = await page.screenshot({animations:'disabled',timeout:8000});
    const source = await page.locator('body').innerText({timeout:4000});
    return {viewport,finalUrl:page.url(),png,text:source.slice(0,12000),connections:proxy.connections,denied:proxy.denied};
  } finally {
    try { await browser?.close(); }
    finally { await proxy.close(); }
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    for (const viewport of [{width:1440,height:960},{width:390,height:844}]) {
      const {finalUrl,png,text,connections,denied} = await captureOwnedPage(viewport);
      console.log(JSON.stringify({viewport,finalUrl,pngBytes:png.length,sha256:createHash('sha256').update(png).digest('hex'),
        textCharacters:text.length,connections,denied}));
    }
  } catch (error) { console.error(error.message); process.exitCode=1; }
}
