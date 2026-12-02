import {chromium} from 'playwright';
import {mkdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const folder=new URL('./review/',import.meta.url);
const screenshots=new URL('./screenshots/',folder);
const actions={
  'audit-received':null,
  'audit-ready':'https://example.invalid/audit/shared/sample-report#sample',
  'portal-invitation':'https://example.invalid/invite/sample',
  'auth-invitation':'https://example.invalid/#auth=type=invite&token_hash=preview',
  'password-recovery':'https://example.invalid/#auth=type=recovery&token_hash=preview',
  'account-confirmation':'https://example.invalid/verify/sample',
};
const slugs=Object.keys(actions);
const browser=await chromium.launch({channel:'chrome'});
const records=[];
await mkdir(screenshots,{recursive:true});

try {
  for(const [mode,width] of [['desktop',760],['mobile',390]]) {
    const context=await browser.newContext({viewport:{width,height:740},colorScheme:'light'});
    for(const slug of slugs) {
      const page=await context.newPage();
      await page.goto(new URL(slug+'.html',folder).href);
      const layout=await page.evaluate(()=>({
        width:document.documentElement.scrollWidth,
        height:document.documentElement.scrollHeight,
        canvas:getComputedStyle(document.body).backgroundColor,
        paper:getComputedStyle(document.querySelector('.paper')).backgroundColor,
        ink:getComputedStyle(document.querySelector('h1')).color,
        padding:getComputedStyle(document.querySelector('.content')).paddingLeft,
        paperWidth:document.querySelector('.paper').getBoundingClientRect().width,
        paperHeight:document.querySelector('.paper').getBoundingClientRect().height,
        button:document.querySelector('.button')?getComputedStyle(document.querySelector('.button')).backgroundColor:null,
        paperArt:getComputedStyle(document.querySelector('.paper')).backgroundImage,
        loadedImages:[...document.images].filter(img=>img.naturalWidth>0).length,
        remoteImages:[...document.images].filter(img=>img.src.startsWith('http')).length,
      }));
      assert.ok(layout.width<=width,slug+' overflows '+mode);
      assert.equal(layout.paper,'rgb(247, 246, 246)');
      assert.equal(layout.ink,'rgb(17, 17, 17)');
      assert.equal(layout.canvas,'rgb(227, 225, 225)');
      assert.match(layout.paperArt,/audit-ready-paper\.jpg/);
      assert.ok(Math.abs(parseFloat(layout.padding)/layout.paperWidth-(mode==='mobile'?0.064:0.088))<0.001);
      assert.ok(layout.paperHeight/layout.paperWidth>=(mode==='mobile'?1.4:1.15),slug+' looks square in '+mode);
      assert.equal(layout.loadedImages,slug==='audit-ready'?3:actions[slug]?1:0);
      const link=page.getByRole('link');
      assert.equal(await link.count(),actions[slug]?1:0);
      assert.equal(layout.button,actions[slug]?'rgb(34, 34, 33)':null);
      if(actions[slug]) {
        assert.equal(await link.getAttribute('href'),actions[slug]);
        await page.keyboard.press('Tab');
        assert.equal(await link.evaluate(element=>element===document.activeElement),true);
        await link.blur();
      }
      assert.equal(layout.remoteImages,0);
      await page.screenshot({path:fileURLToPath(new URL(slug+'-'+mode+'.png',screenshots)),fullPage:true});
      if(mode==='mobile') {
        await page.setViewportSize({width:320,height:740});
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),slug+' overflows at 320px');
        await page.evaluate(()=>document.querySelectorAll('style').forEach(node=>node.remove()));
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),slug+' overflows at 320px without style blocks');
      }
      records.push({slug,mode,width,padding:layout.padding,paperHeight:Math.round(layout.paperHeight)});
      await page.close();
    }
    await context.close();
  }

  const dark=await browser.newPage({viewport:{width:390,height:740},colorScheme:'dark'});
  const contrast={paper:'rgb(29, 29, 29)',ink:'rgb(245, 245, 245)',button:'rgb(237, 237, 237)',action:'rgb(17, 17, 17)'};
  for(const slug of slugs) {
    await dark.goto(new URL(slug+'.html',folder).href);
    const colors=await dark.evaluate(()=>({
      paper:getComputedStyle(document.querySelector('.paper')).backgroundColor,
      ink:getComputedStyle(document.querySelector('.headline')).color,
      button:document.querySelector('.button')?getComputedStyle(document.querySelector('.button')).backgroundColor:null,
      action:document.querySelector('.button-text')?getComputedStyle(document.querySelector('.button-text')).color:null,
    }));
    assert.deepEqual(colors,actions[slug]?contrast:{...contrast,button:null,action:null},slug);
    if(slug==='audit-ready')await dark.screenshot({path:fileURLToPath(new URL('audit-ready-mobile-dark.png',screenshots)),fullPage:true});
  }

  const gallery=await browser.newPage({viewport:{width:1000,height:780}});
  await gallery.goto(new URL('index.html',folder).href);
  assert.equal(await gallery.locator('iframe').count(),6);
  await gallery.getByRole('button',{name:'Mobile'}).click();
  await gallery.waitForFunction(()=>Math.round(document.querySelector('iframe').getBoundingClientRect().width)===390);
  assert.equal(await gallery.locator('iframe').first().contentFrame().locator('h1').isVisible(),true);
  await gallery.getByRole('button',{name:'Desktop'}).click();
  await gallery.waitForFunction(()=>Math.round(document.querySelector('iframe').getBoundingClientRect().width)===760);
  const readyFrame=gallery.locator('#audit-ready iframe');
  await readyFrame.scrollIntoViewIfNeeded();
  const readyHeading=readyFrame.contentFrame().getByRole('heading',{name:'Your website audit is ready.'});
  await readyHeading.waitFor();
  assert.equal(await readyHeading.evaluate(heading=>[...heading.ownerDocument.images].every(img=>img.naturalWidth>0)),true);
  await writeFile(new URL('render-verification.json',screenshots),JSON.stringify({captures:records,darkMode:contrast,inlineMobileFallback:'passed'},null,2)+'\n');
  console.log('Rendered six templates at 760px and 390px, checked dark mode and inline mobile fallbacks, and verified the gallery controls.');
}finally{
  await browser.close();
}
