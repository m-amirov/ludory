import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// Owner-authorized project only. This browser test serves the exact packaged web
// bytes at the same isolated HTTPS origin; it does not attest physical WebView.
const project = process.argv[2];
if (!project || process.argv[3] !== '--trusted') throw new Error('Supply generated project path and --trusted for own game');
const root = path.join(project,'app/src/main/assets/game');
const receipt = JSON.parse(fs.readFileSync(path.join(project,'rustore.export.json')));
assert.equal(receipt.status,'ANDROID_PROJECT_BUILT');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const assets = new Map(receipt.writes.filter(f=>f.path.startsWith('app/src/main/assets/game/')).map(f=>[f.path.slice('app/src/main/assets/game/'.length),f]));
const types={'.html':'text/html','.js':'application/javascript','.mjs':'application/javascript','.json':'application/json','.css':'text/css','.webp':'image/webp','.png':'image/png','.jpg':'image/jpeg','.svg':'image/svg+xml','.mp3':'audio/mpeg','.ttf':'font/ttf','.txt':'text/plain'};
const b=await chromium.launch({headless:true});
const context=await b.newContext({viewport:{width:390,height:844},deviceScaleFactor:1,isMobile:true,hasTouch:true,locale:'ru-RU',serviceWorkers:'block'});
const page=await context.newPage();
const errors=[],missing=[],remote=[],requested=[];
page.on('pageerror',e=>errors.push(e.message));
page.on('console',m=>{if(m.type()==='error')errors.push('console:'+m.text())});
await page.route('**/*',async r=>{
  const u=new URL(r.request().url());
  if(u.origin!=='https://appassets.androidplatform.net'||!u.pathname.startsWith('/game/')) {remote.push(u.origin+u.pathname);await r.abort();return}
  const name=u.pathname.slice(6);requested.push(name);
  if(!assets.has(name)){missing.push(name);await r.fulfill({status:404,body:''});return}
  const f=path.join(root,...name.split('/'));
  if(!fs.existsSync(f)){missing.push(name);await r.fulfill({status:404,body:''});return}
  const bytes=fs.readFileSync(f),bound=assets.get(name);
  assert.equal(bytes.length,bound.size);assert.equal(sha(bytes),bound.sha256);
  const type=types[path.extname(f)]??'application/octet-stream';
  await r.fulfill({status:200,contentType:type,body:bytes});
});
const opened='https://appassets.androidplatform.net/game/index.html';
const waitReady = ()=>page.waitForFunction(()=>document.querySelector('#status')?.dataset.rustoreReady==='true',null,{timeout:15000});
const beat = ()=>page.evaluate(()=>document.querySelector('.ludory-narrative__panel')?.dataset.beatId);
const lang=()=>page.evaluate(()=>document.documentElement.lang);
const menu=()=>page.evaluate(()=>document.querySelector('#game').inert);
const back=()=>page.evaluate(()=>window.LudoryRuStore.goBack());
const select=(key)=>page.locator('[data-ui="'+key+'"]');
const screenshot=(name)=>page.screenshot({path:path.join(project,name+'.png')});
try {
  await page.goto(opened); await waitReady();
  assert.equal(await lang(),'ru');
  assert.equal(await menu(),true);
  assert.equal(await page.evaluate(()=>document.querySelector('#status').dataset.interstitialStatus),receipt.ads==='YANDEX_PRODUCTION_CONFIGURED'?'production-ads-provider':receipt.ads==='YANDEX_DEMO_ONLY'?'demo-ads-provider':'no-ads-ready');
  await screenshot('qa-home-ru-390');
  await select('continue-story').click();assert.equal(await menu(),false);
  await page.waitForTimeout(600);
  const first=await beat();assert.ok(first);
  await screenshot('qa-reader-ru-390');
  const nativeCtx=await page.evaluate(()=>{
    const event=new MouseEvent('contextmenu',{bubbles:true,cancelable:true});
    document.querySelector('#game').dispatchEvent(event);
    return {prevented:event.defaultPrevented,select:getComputedStyle(document.querySelector('#game')).userSelect};
  });
  assert.deepEqual(nativeCtx,{prevented:true,select:'none'});
  // Accepted UI tap can still be queued before pause clears the host input.
  // The uncommitted click must not lock pagination after native resume.
  await page.evaluate(()=>{
    document.querySelector('.ludory-narrative__panel p').click();
    window.LudoryRuStore.lifecycle(false);
  });
  await page.touchscreen.tap(195,760);await page.waitForTimeout(250);
  assert.equal(await beat(),first,'native paused host must not advance');
  await page.evaluate(()=>window.LudoryRuStore.lifecycle(true));
  for(let i=0;i<8 && (await beat())===first;i++){await page.touchscreen.tap(195,760);await page.waitForTimeout(180)}
  assert.notEqual(await beat(),first,'resumed native host must advance on an actual tap');
  const played=await beat();
  assert.equal(await back(),true);assert.equal(await menu(),true);
  await select('settings').click();
  assert.equal(await back(),true,'Back should hide open settings');
  await select('settings').click();
  await page.locator('#save').click();
  await page.waitForFunction(()=>Object.keys(localStorage).some(k=>k.startsWith('ludory:rustore:v1:')&&k.endsWith(':narrative-demo')),null,{timeout:10000});
  const checkpoint=await page.evaluate(()=>JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k=>k.startsWith('ludory:rustore:v1:')&&k.endsWith(':narrative-demo')))));
  assert.equal(checkpoint.snapshot.state.narrative.sceneId,'s01-airport');
  await page.locator('#language').click();
  await page.waitForFunction(()=>document.documentElement.lang==='en');
  await screenshot('qa-home-en-390');
  await page.reload();await waitReady();assert.equal(await lang(),'en');
  assert.equal(await beat(),played,'same checkpoint restored on fresh launch');
  assert.equal(await menu(),true);
  await select('continue-story').click();
  await page.waitForTimeout(500);
  await screenshot('qa-restored-en-390');
  await page.setViewportSize({width:360,height:640});await page.waitForTimeout(300);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  await screenshot('qa-reader-en-360');
  await page.setViewportSize({width:844,height:390});await page.waitForTimeout(300);
  assert.equal(await beat(),played);
  await screenshot('qa-reader-en-landscape');
  assert.deepEqual(missing,[]);assert.deepEqual(remote,[]);assert.deepEqual(errors,[]);
  assert.ok(requested.some(x=>x.startsWith('assets/audio/music/')));
  const result={status:'PASS_BROWSER_PACKAGED_BYTES',viewport:[390,844],first,played,resumedBeat:await beat(),locale:await lang(),
    localSave:true,backgroundPause:true,contextMenuSuppressed:true,systemBackContract:true,offlineRequests:requested.length,
    audioAssetRequested:true,remoteRequests:remote,missing,errors,actualAndroidDevice:'NOT_RUN'};
  fs.writeFileSync(path.join(project,'qa-rustore-browser.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
} finally { await b.close(); }
