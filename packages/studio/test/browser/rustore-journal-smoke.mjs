import {chromium} from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

// Replay a trusted owner-provided route, capture a real previous-version save,
// then verify exact updated package, not a forged narrative snapshot.
const [baseline,candidate,routeFile,journalFile,ack]=process.argv.slice(2);
if(!baseline||!candidate||!routeFile||!journalFile||ack!=='--trusted')throw new Error('Provide baseline/candidate/route/notes and --trusted');
const route=JSON.parse(fs.readFileSync(routeFile)).route;
const notes=JSON.parse(fs.readFileSync(journalFile)).notes;
const sha=x=>createHash('sha256').update(x).digest('hex');
const types={'.html':'text/html','.js':'application/javascript','.mjs':'application/javascript','.json':'application/json','.css':'text/css','.webp':'image/webp','.png':'image/png','.jpg':'image/jpeg','.svg':'image/svg+xml','.mp3':'audio/mpeg','.ttf':'font/ttf','.txt':'text/plain'};
const b=await chromium.launch({headless:true});
const errors=[],missing=[],remote=[];
async function launch(project,previousSave){
  const root=path.join(project,'app/src/main/assets/game'),receipt=JSON.parse(fs.readFileSync(path.join(project,'rustore.export.json')));
  const inventory=new Map(receipt.writes.filter(f=>f.path.startsWith('app/src/main/assets/game/')).map(f=>[f.path.slice('app/src/main/assets/game/'.length),f]));
  const c=await b.newContext({viewport:{width:360,height:800},deviceScaleFactor:2.57,isMobile:true,hasTouch:true,locale:'ru-RU',serviceWorkers:'block'});
  if(previousSave)await c.addInitScript(saved=>{if(location.origin==='https://appassets.androidplatform.net'){for(const [k,v] of Object.entries(saved))localStorage.setItem(k,v);}},previousSave);
  const p=await c.newPage();p.on('pageerror',e=>errors.push(e.message));p.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
  await p.route('**/*',async r=>{
    const u=new URL(r.request().url());
    if(u.origin!=='https://appassets.androidplatform.net'||!u.pathname.startsWith('/game/')){remote.push(u.href);await r.abort();return}
    const name=u.pathname.slice(6),bound=inventory.get(name),file=path.join(root,...name.split('/'));
    if(!bound||!fs.existsSync(file)){missing.push(name);await r.fulfill({status:404,body:''});return}
    const bytes=fs.readFileSync(file);
    assert.equal(bytes.length,bound.size);assert.equal(sha(bytes),bound.sha256);
    await r.fulfill({status:200,contentType:types[path.extname(file)]??'application/octet-stream',body:bytes});
  });
  const ready=()=>p.waitForFunction(()=>document.querySelector('#status')?.dataset.rustoreReady==='true');
  await p.goto('https://appassets.androidplatform.net/game/index.html');await ready();
  await p.locator('[data-ui="continue-story"]').click();
  return {c,p,ready};
}
const beat=p=>p.evaluate(()=>document.querySelector('.ludory-narrative__panel')?.dataset.beatId);
async function waitBeat(p,id){await p.waitForFunction(x=>document.querySelector('.ludory-narrative__panel')?.dataset.beatId===x,id);}
async function action(p,event){
  const old=await beat(p);assert.equal(old,event.beat);
  const changed=await p.evaluate(async ({action,old})=>{
    const button=[...document.querySelectorAll('button[data-action]')].find(x=>x.dataset.action===action&&!x.disabled);
    if(!button)throw new Error('Action unavailable: '+action);button.click();
    for(let i=0;i<120;i++){await new Promise(requestAnimationFrame);const n=document.querySelector('.ludory-narrative__panel')?.dataset.beatId;if(n!==old)return n;}
    throw new Error('Action not committed: '+old);
  },{action:event.action,old});
  return changed;
}
const toggle=p=>p.locator('.ludory-narrative__toolbar [data-ui="journal"]').click();
const ids=p=>p.locator('[data-ui="travel-journal"] [data-note-id]').evaluateAll(x=>x.map(e=>e.dataset.noteId));
const count=p=>p.locator('[data-ui="travel-journal"]').getAttribute('data-note-count');
const expected=log=>{
  const result=[],seen=new Set();
  for(const a of log){const n=notes.find(n=>n.triggers.some(t=>t.beatId===a.beatId&&t.optionId===a.optionId));if(n&&!seen.has(n.id)){seen.add(n.id);result.push(n.id);}}
  return result.reverse();
};
async function save(p){
  await p.locator('[data-ui="open-menu"]').click();
  await p.locator('[data-ui="settings"]').click();await p.locator('#save').click();
  // Read only the actual saved checkpoint created by the authored engine.
  await p.waitForFunction(()=>Object.keys(localStorage).some(k=>k.startsWith('ludory:rustore:v1:')&&k.endsWith(':narrative-demo')));
  return p.evaluate(()=>Object.fromEntries(Object.keys(localStorage).map(k=>[k,localStorage.getItem(k)])));
}
const result={status:'RUNNING',actualAndroidDevice:'NOT_RUN'};
try{
  const fresh=await launch(candidate);
  const p=fresh.p;
  try{
    await waitBeat(p,'s01-airport-01');await toggle(p);assert.equal(await count(p),'0');await toggle(p);
    await p.locator('.ludory-narrative__panel > p').first().tap();await waitBeat(p,'s01-airport-02');await toggle(p);assert.equal(await count(p),'0');await toggle(p);
    await p.locator('.ludory-narrative__panel > p').first().tap();await waitBeat(p,'s01-airport-03');await toggle(p);assert.deepEqual(await ids(p),['s01-airport-02']);
    await p.screenshot({path:path.join(candidate,'qa-journal-first-note.png')});
    await p.locator('.ludory-narrative__toolbar button[data-action="narrative:back"]').click();await waitBeat(p,'s01-airport-02');assert.equal(await count(p),'0');
    await toggle(p);await action(p,route[1]);await waitBeat(p,'s01-airport-03');await toggle(p);assert.deepEqual(await ids(p),['s01-airport-02']);await toggle(p);
    for(const entry of route.slice(2,route.findIndex(r=>r.beat==='s01-seat-choice')))await action(p,entry);
    await waitBeat(p,'s01-seat-choice');
    await action(p,{beat:'s01-seat-choice',action:'narrative:choose:s01-seat-choice:front-eric'});
    await toggle(p);assert.ok((await ids(p)).includes('s01-seat-choice-front-eric'));assert.ok(!(await ids(p)).includes('s01-seat-choice-back-nick'));
    await p.locator('.ludory-narrative__toolbar button[data-action="narrative:back"]').click();await waitBeat(p,'s01-seat-choice');assert.ok(!(await ids(p)).includes('s01-seat-choice-front-eric'));
    await toggle(p);await action(p,{beat:'s01-seat-choice',action:'narrative:choose:s01-seat-choice:back-nick'});await toggle(p);
    assert.ok((await ids(p)).includes('s01-seat-choice-back-nick'));assert.ok(!(await ids(p)).includes('s01-seat-choice-front-eric'));
    result.branchRewind=true;result.firstNoteNoSpoilers=true;result.noDuplicate=true;
    await toggle(p);
    await save(p);await p.locator('#language').click();await p.waitForFunction(()=>document.documentElement.lang==='en');
    await p.reload();await fresh.ready();await p.locator('[data-ui="continue-story"]').click();await toggle(p);
    assert.ok((await ids(p)).includes('s01-seat-choice-back-nick'));assert.equal(await p.locator('[data-ui="travel-journal"] h3').textContent(),'Travel notes');
    result.freshSaveRestore=true;result.freshNotes=await ids(p);
  }finally{await fresh.c.close();}
  const old=await launch(baseline);
  const stop=route.findIndex(r=>r.beat==='s03-editorial-01');
  let oldSave,log;
  try{
    for(const entry of route.slice(0,stop))await action(old.p,entry);
    await waitBeat(old.p,'s03-editorial-01');oldSave=await save(old.p);
    const key=Object.keys(oldSave).find(k=>k.startsWith('ludory:rustore:v1:')&&k.endsWith(':narrative-demo'));
    const record=JSON.parse(oldSave[key]);log=record.snapshot.state.narrative.actionLog;
    assert.equal(log.length,stop);assert.equal(record.snapshot.state.narrative.sceneId,'s03-editorial');
  }finally{await old.c.close();}
  const updated=await launch(candidate,oldSave);
  try{
    await waitBeat(updated.p,'s03-editorial-01');await toggle(updated.p);
    assert.deepEqual(await ids(updated.p),expected(log));
    assert.ok(!(await ids(updated.p)).includes('s03-editorial-01'));
    assert.ok((await ids(updated.p)).includes('s01-seat-choice-front-eric'));
    assert.ok(!(await ids(updated.p)).includes('s01-seat-choice-back-nick'));
    result.oldSaveActionCount=log.length;result.oldSaveNoteIds=await ids(updated.p);
    await updated.p.screenshot({path:path.join(candidate,'qa-journal-day3-ru.png')});
    result.layout=await updated.p.evaluate(()=>{
      const panel=document.querySelector('.ludory-narrative__panel'),list=document.querySelector('.rustore-journal-list');
      return {viewport:[innerWidth,innerHeight],documentWidth:document.documentElement.scrollWidth,panelClient:panel.clientHeight,panelScroll:panel.scrollHeight,listWidth:list.getBoundingClientRect().width,entryCount:list.children.length};
    });
    assert.ok(result.layout.documentWidth<=360);assert.ok(result.layout.panelScroll>result.layout.panelClient);
    await updated.p.locator('.ludory-narrative__panel').evaluate(e=>e.scrollTop=e.scrollHeight);
    await updated.p.screenshot({path:path.join(candidate,'qa-journal-day3-scroll.png')});
    await toggle(updated.p);await updated.p.locator('.ludory-narrative__panel > p').first().tap();
    await updated.p.waitForFunction(()=>document.querySelector('.ludory-narrative__panel')?.dataset.beatId!=='s03-editorial-01');await toggle(updated.p);
    assert.equal((await ids(updated.p))[0],'s03-editorial-01');result.newNoteAfterReading=true;
    assert.equal((await ids(updated.p)).length,result.oldSaveNoteIds.length+1);
    result.upgradeExistingSave=true;
  }finally{await updated.c.close();}
  assert.deepEqual(errors,[]);assert.deepEqual(missing,[]);assert.deepEqual(remote,[]);
  Object.assign(result,{status:'PASS_REAL_ROUTE_AND_SAVE',availableNotes:notes.length,errors,missing,remote});
  fs.writeFileSync(path.join(candidate,'qa-journal.json'),JSON.stringify(result,null,2));
  console.log(JSON.stringify(result));
}finally{await b.close();}
