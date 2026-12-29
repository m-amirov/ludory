import {chromium} from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

// Authorized synthetic route only. Native MessagePort is mocked; no SDK ad network,
// actual impression, production ad ID, or device acceptance is inferred.
const [project,traceFile,ack]=process.argv.slice(2);
if(!project||!traceFile||ack!=='--trusted')throw new Error('Provide verified project and synthetic trace with --trusted');
const trace=JSON.parse(fs.readFileSync(traceFile));
assert.ok(Array.isArray(trace.actionLog));
const root=path.join(project,'app/src/main/assets/game'),receipt=JSON.parse(fs.readFileSync(path.join(project,'rustore.export.json')));
assert.ok(['YANDEX_DEMO_ONLY','YANDEX_PRODUCTION_CONFIGURED'].includes(receipt.ads));
const production=receipt.ads==='YANDEX_PRODUCTION_CONFIGURED';
const assets=new Map(receipt.writes.filter(f=>f.path.startsWith('app/src/main/assets/game/')).map(f=>[f.path.slice('app/src/main/assets/game/'.length),f]));
const types={'.html':'text/html','.js':'application/javascript','.mjs':'application/javascript','.json':'application/json','.css':'text/css','.webp':'image/webp','.png':'image/png','.jpg':'image/jpeg','.svg':'image/svg+xml','.mp3':'audio/mpeg','.ttf':'font/ttf','.txt':'text/plain'};
const b=await chromium.launch({headless:true});
const context=await b.newContext({viewport:{width:360,height:800},deviceScaleFactor:1,isMobile:true,hasTouch:true,locale:'ru-RU',serviceWorkers:'block'});
await context.addInitScript(()=>{
  const now=Date.now.bind(Date);let extra=0;
  Date.now=()=>now()+extra;
  window.advanceDemoTestClock=ms=>extra+=ms;
});
const p=await context.newPage(),errors=[],remote=[],missing=[];
p.on('pageerror',e=>errors.push(e.message));p.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
await p.route('**/*',async r=>{
  const u=new URL(r.request().url());
  if(u.origin!=='https://appassets.androidplatform.net'||!u.pathname.startsWith('/game/')){remote.push(u.href);await r.abort();return}
  const name=u.pathname.slice(6),file=path.join(root,...name.split('/')),row=assets.get(name);
  if(!row||!fs.existsSync(file)){missing.push(name);await r.fulfill({status:404,body:''});return}
  const bytes=fs.readFileSync(file);
  assert.equal(bytes.length,row.size);assert.equal(createHash('sha256').update(bytes).digest('hex'),row.sha256);
  await r.fulfill({status:200,body:bytes,contentType:types[path.extname(name)]??'application/octet-stream'});
});
try{
  await p.goto('https://appassets.androidplatform.net/game/index.html');
  await p.waitForFunction(()=>document.querySelector('#status')?.dataset.rustoreReady==='true');
  await p.locator('[data-ui="continue-story"]').click();
  await p.evaluate(production=>{
    const channel=new MessageChannel(),port=channel.port1;
    window.syntheticDemoRequests=[];window.syntheticPrivacyRequests=[];
    port.onmessage=e=>{
      if(/^privacy:(ru|en)$/.test(e.data)){window.syntheticPrivacyRequests.push(e.data);return;}
      if(!/^show:[1-9][0-9]*$/.test(e.data))return;
      window.syntheticDemoRequests.push({request:e.data,beat:document.querySelector('.ludory-narrative__panel')?.dataset.beatId});
      // Deliberate no-fill; report no impression and release the gateway.
      setTimeout(()=>port.postMessage('result:'+e.data.split(':')[1]+':0'),50);
    };
    window.postMessage(production?'LUDORY_ADS_PRODUCTION_PORT_V1':'LUDORY_ADS_DEMO_PORT_V1',location.origin,[channel.port2]);
    port.postMessage('ready:1');
    window.advanceDemoTestClock(301000);
  },production);
  if(production){
    await p.locator('[data-ui="open-menu"]').click();await p.locator('[data-ui="settings"]').click();
    await p.locator('[data-ui="ad-privacy"]').click();
    await p.waitForFunction(()=>window.syntheticPrivacyRequests.includes('privacy:ru'));
    assert.match(await p.locator('[data-ui="ad-sdk-about"]').textContent(),/Yandex Mobile Ads SDK/);
    await p.evaluate(()=>window.LudoryRuStore.goBack());await p.locator('[data-ui="continue-story"]').click();
  }
  const firstBoundary=trace.actionLog.findIndex(a=>a.beatId==='s05-intro-01');
  assert.ok(firstBoundary>1);
  // Walk exact prior synthetic actions until the first authored episode boundary.
  let readCount=0;
  for(const a of trace.actionLog.slice(0,firstBoundary+1)){
    const after=await p.evaluate(async ({beatId,type,optionId})=>{
      const panel=()=>document.querySelector('.ludory-narrative__panel');
      if(panel()?.dataset.beatId!==beatId)throw new Error('Synthetic route differs at '+beatId);
      const action='narrative:'+type+':'+beatId+(optionId?':'+optionId:'');
      const button=[...document.querySelectorAll('button[data-action]')].find(x=>x.dataset.action===action&&!x.disabled);
      if(!button)throw new Error('Missing route action '+action);
      button.click();
      for(let i=0;i<120;i++){await new Promise(requestAnimationFrame);const next=panel()?.dataset.beatId;if(next!==beatId)return next;}
      throw new Error('No committed transition '+beatId);
    },a);
    readCount++;
    if(after==='s05-intro-01'){
      await p.waitForFunction(()=>window.syntheticDemoRequests.length===1,null,{timeout:10000});
      assert.deepEqual(await p.evaluate(()=>window.syntheticDemoRequests),[{request:'show:1',beat:'s05-intro-01'}]);
      await p.waitForTimeout(150); // The fake no-fill has completed.
    }else if(readCount<firstBoundary){
      assert.equal(await p.evaluate(()=>window.syntheticDemoRequests.length),0);
    }
  }
  assert.equal(await p.evaluate(()=>document.querySelector('.ludory-narrative__panel').dataset.beatId),'s05-intro-02');
  assert.deepEqual(await p.evaluate(()=>window.syntheticDemoRequests),[{request:'show:1',beat:'s05-intro-01'}]);
  assert.deepEqual(errors,[]);assert.deepEqual(remote,[]);assert.deepEqual(missing,[]);
  const result={status:'PASS_SIMULATED_BOUNDARY_NO_FILL',realRouteActions:readCount,syntheticRequests:await p.evaluate(()=>window.syntheticDemoRequests),
    nextBeatAfterNoFill:'s05-intro-02',remote,missing,errors,privacyUI:production?await p.evaluate(()=>window.syntheticPrivacyRequests):'NOT_APPLICABLE',actualSdkImpression:'NOT_RUN',actualAndroidDevice:'NOT_RUN'};
  fs.writeFileSync(path.join(project,'qa-ads-boundary.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}finally{await b.close();}
