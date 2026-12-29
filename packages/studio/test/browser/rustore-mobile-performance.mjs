import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// Owner-provided route evidence, exact package projects, no external traffic.
const [baseline,candidate,routeFile,ack,previousReport]=process.argv.slice(2);
if(!baseline||!candidate||!routeFile||ack!=='--trusted')throw new Error('SDK-free baseline/candidate/route required; --trusted');
const route=JSON.parse(fs.readFileSync(routeFile)).route;
const target='s03-editorial-01';
const stopAt=route.findIndex(r=>r.beat===target);
assert.ok(stopAt>0);
const b=await chromium.launch({headless:true});
const types={'.html':'text/html','.js':'application/javascript','.mjs':'application/javascript','.json':'application/json','.css':'text/css','.webp':'image/webp','.png':'image/png','.jpg':'image/jpeg','.svg':'image/svg+xml','.mp3':'audio/mpeg','.ttf':'font/ttf','.txt':'text/plain'};
const sha=x=>createHash('sha256').update(x).digest('hex');
async function run(project,expectOptimized){
  const root=path.join(project,'app/src/main/assets/game');
  const receipt=JSON.parse(fs.readFileSync(path.join(project,'rustore.export.json')));
  const assets=new Map(receipt.writes.filter(f=>f.path.startsWith('app/src/main/assets/game/')).map(f=>[f.path.slice('app/src/main/assets/game/'.length),f]));
  const c=await b.newContext({viewport:{width:360,height:800},deviceScaleFactor:2.57,isMobile:true,hasTouch:true,locale:'ru-RU',serviceWorkers:'block'});
  const p=await c.newPage();const errors=[],missing=[],remote=[],requests=[];
  p.on('pageerror',e=>errors.push(e.message));p.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
  await p.route('**/*',async r=>{
    const u=new URL(r.request().url());
    if(u.origin!=='https://appassets.androidplatform.net'||!u.pathname.startsWith('/game/')){remote.push(u.href);await r.abort();return}
    const name=u.pathname.slice(6);requests.push({name,time:Date.now()});
    const bound=assets.get(name),file=path.join(root,...name.split('/'));
    if(!bound||!fs.existsSync(file)){missing.push(name);await r.fulfill({status:404,body:''});return}
    const bytes=fs.readFileSync(file);
    assert.equal(bytes.length,bound.size);assert.equal(sha(bytes),bound.sha256);
    // Controlled asset-read delay, not claimed actual Android latency.
    if(name.endsWith('.webp'))await new Promise(r=>setTimeout(r,60));
    await r.fulfill({status:200,contentType:types[path.extname(file)]??'application/octet-stream',body:bytes,headers:{'Cache-Control':'no-store'}});
  });
  const result={project:path.basename(project),controlledReadDelayMs:60,routeLength:stopAt,timings:[],imageRequests:0,expectedTarget:target};
  try{
    await p.goto('https://appassets.androidplatform.net/game/index.html');
    await p.waitForFunction(()=>document.querySelector('#status')?.dataset.rustoreReady==='true');
    await p.locator('[data-ui="continue-story"]').click();
    // Baseline/proposed actual action sequence; no forged snapshot or bypass of graph.
    for(const entry of route.slice(0,stopAt)){
      const sample=await p.evaluate(async ({expected,action})=>{
        const panel=()=>document.querySelector('.ludory-narrative__panel');
        const stage=()=>document.querySelector('.ludory-narrative__stage');
        const art=()=>[...stage()?.querySelectorAll(':scope > img[data-role]')??[]];
        const src=()=>art().map(i=>i.src).join('|');
        const old=panel()?.dataset.beatId;
        if(old!==expected)throw new Error('Unexpected beat '+old+' expected '+expected);
        const button=[...document.querySelectorAll('button[data-action]')].find(x=>x.dataset.action===action&&!x.disabled);
        if(!button)throw new Error('Action unavailable: '+action);
        const former=src(),started=performance.now();button.click();
        let blankFrames=0,changed=false;
        while(performance.now()-started<1800){
          await new Promise(requestAnimationFrame);
          changed=panel()?.dataset.beatId!==old;
          const images=art(),visible=images.length&&images.every(i=>i.complete&&i.naturalWidth>0);
          const held=Boolean(stage()?.querySelector('.original-stage-hold'));
          if(changed&&!visible&&!held)blankFrames++;
          if(changed&&visible&&src()!==former)return {ms:performance.now()-started,changedMedia:true,blankFrames,beat:panel()?.dataset.beatId};
          if(changed&&src()===former)return {ms:performance.now()-started,changedMedia:false,blankFrames,beat:panel()?.dataset.beatId};
        }
        throw new Error('Timeout advancing '+old);
      },{expected:entry.beat,action:entry.action});
      if(sample.changedMedia)result.timings.push(sample);
      // Reader dwell gives speculative decoder time, but no multi-minute test.
      await p.waitForTimeout(70);
    }
    await p.waitForFunction(id=>document.querySelector('.ludory-narrative__panel')?.dataset.beatId===id,target);
    await p.waitForFunction(()=>document.querySelector('.ludory-narrative__stage > img[data-role]')?.naturalWidth>0);
    const snapshot=async()=>p.evaluate(()=>{
      const panel=document.querySelector('.ludory-narrative__panel'),im=document.querySelector('.ludory-narrative__stage > img[data-role]');
      return {beat:panel.dataset.beatId,page:panel.dataset.readerPage,pages:Number(panel.dataset.readerPageCount),text:[...panel.children].find(x=>x.tagName==='P'&&!x.classList.contains('ludory-narrative__speaker'))?.textContent,
        image:im.src.split('/').pop(),w:im.naturalWidth,h:im.naturalHeight,overflow:panel.scrollHeight>panel.clientHeight+2,cssViewport:[innerWidth,innerHeight],dpr:devicePixelRatio};
    });
    result.ru=await snapshot();
    await p.screenshot({path:path.join(project,'qa-s03-360x800.png')});
    // Observe the actual full page fragments using the ordinary touch path.
    const fragments=[result.ru.text];
    for(let i=1;i<result.ru.pages;i++){
      await p.locator('.ludory-narrative__panel > p').first().tap();await p.waitForTimeout(100);
      const step=await snapshot();assert.equal(step.beat,target);fragments.push(step.text);
    }
    result.concatenated=fragments.join('');
    await p.locator('[data-ui="open-menu"]').click();
    await p.locator('[data-ui="settings"]').click();
    await p.locator('#save').click();
    await p.waitForFunction(()=>Object.keys(localStorage).some(k=>k.startsWith('ludory:rustore:v1:')&&k.endsWith(':narrative-demo')));
    await p.locator('#language').click();
    await p.waitForFunction(()=>document.documentElement.lang==='en');
    await p.reload();await p.waitForFunction(()=>document.querySelector('#status')?.dataset.rustoreReady==='true');
    await p.locator('[data-ui="continue-story"]').click();await p.waitForTimeout(150);
    result.en=await snapshot();assert.equal(result.en.beat,target);
    await p.screenshot({path:path.join(project,'qa-s03-en-360x800.png')});
    result.enFragments=[result.en.text];
    for(let i=1;i<result.en.pages;i++){
      await p.locator('.ludory-narrative__panel > p').first().tap();await p.waitForTimeout(100);
      const step=await snapshot();assert.equal(step.beat,target);result.enFragments.push(step.text);
    }
    await p.setViewportSize({width:390,height:844});await p.waitForTimeout(200);
    result.tall=await snapshot();assert.equal(result.tall.beat,target);
    await p.screenshot({path:path.join(project,'qa-s03-en-390x844.png')});
    result.imageRequests=requests.filter(r=>r.name.endsWith('.webp')).length;
    result.uniqueImageRequests=new Set(requests.filter(r=>r.name.endsWith('.webp')).map(r=>r.name)).size;
    result.errors=errors;result.missing=missing;result.remote=remote;
    assert.deepEqual(errors,[]);assert.deepEqual(missing,[]);assert.deepEqual(remote,[]);
    if(expectOptimized){
      assert.match(result.ru.image,/guesthouse-morning-rustore-portrait/);
      assert.equal(result.ru.pages,1);assert.equal(result.ru.overflow,false);
    }
    return result;
  }finally{await c.close();}
}
try{
  const a=previousReport?JSON.parse(fs.readFileSync(previousReport)).baseline:await run(baseline,false);
  assert.equal(a.project,path.basename(baseline));console.log('BASELINE',JSON.stringify({...a,timings:a.timings.length}));
  const n=await run(candidate,true);console.log('CANDIDATE',JSON.stringify({...n,timings:n.timings.length}));
  assert.equal(n.concatenated,a.concatenated,'Russian authored prose must survive repagination byte-for-byte');
  assert.equal(n.enFragments.join(''),a.enFragments.join(''),'English prose must survive repagination byte-for-byte');
  const summary=x=>{const sorted=x.timings.map(t=>t.ms).sort((a,b)=>a-b);return {samples:sorted.length,p50:sorted[Math.floor(sorted.length*.5)],p95:sorted[Math.floor(sorted.length*.95)],blankFrames:x.timings.reduce((n,t)=>n+t.blankFrames,0)};};
  fs.writeFileSync(path.join(candidate,'qa-mobile-performance-comparison.json'),JSON.stringify({status:'PASS_BROWSER_CONTROLLED_ROUTE',baseline:a,candidate:n,summary:{baseline:summary(a),candidate:summary(n)},actualAndroidDevice:'NOT_RUN'},null,2));
  console.log('SUMMARY',JSON.stringify({baseline:summary(a),candidate:summary(n)}));
}finally{await b.close();}
