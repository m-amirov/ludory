import test from 'node:test';
import assert from 'node:assert/strict';
import { createMediaCache, collectNearbyMedia, stageUrl, adaptiveReaderLimit } from '../src/rustore-media.mjs';
function fakeView(){
  const idle=[];
  let made=0;
  class Image {constructor(){made++;this.naturalWidth=1000;this.naturalHeight=1600;} async decode(){if(this.src.includes('failed'))throw new Error('test');}}
  return {view:{document:{hidden:false,baseURI:'https://appassets.androidplatform.net/game/index.html'},Image,innerWidth:360,requestIdleCallback:f=>idle.push(f)},async flush(){for(const f of idle.splice(0))f();await new Promise(r=>setImmediate(r));},made:()=>made};
}
test('lookahead holds at most three nearby decoded nodes, hands actual image to renderer, evicts old path',async()=>{
  const f=fakeView(),c=createMediaCache(f.view);
  c.schedule(['a','b','b','c','d']);await f.flush();
  assert.equal(c.stats().entries,3);assert.equal(c.stats().pixels,4800000);
  const a=c.take('a');assert.ok(a);assert.equal(a.src,'a');assert.equal(c.take('a'),null);
  c.schedule(['c','d','failed']);await f.flush();
  assert.equal(c.stats().entries,2);assert.equal(c.take('b'),null);assert.equal(c.take('failed'),null);
  c.clear();assert.equal(c.stats().entries,0);assert.equal(c.stats().hits,1);
});
test('decode budget trims even if the image count is low, background clears speculative work',async()=>{
  const f=fakeView(),c=createMediaCache(f.view,{maxPixels:2000000});
  c.schedule(['a','b','c']);await f.flush();assert.equal(c.stats().entries,1);assert.equal(c.stats().pixels,1600000);
  f.view.document.hidden=true;c.clear();c.schedule(['d']);await f.flush();
  assert.equal(c.stats().entries,0);assert.equal(f.made(),3);
});
test('lookahead reads the next beats and only a bounded set of plausible branches, honors replace-stage layers',()=>{
  const story={scenes:[{id:'one',beats:[{id:'a'},{id:'b',choices:[{targetSceneId:'two'},{targetSceneId:'three'}]}]},{id:'two',beats:[{id:'c'}]},{id:'three',beats:[{id:'d'}]}]};
  const presentation={media:{bg:{src:'assets/bg.webp'},cg:{src:'assets/cg.webp'},person:{src:'assets/person.webp'}},beats:{b:[{background:'bg',portraits:[{mediaId:'person'}]}],c:[{background:'bg',cg:{mediaId:'cg',mode:'replace-stage'}}],d:[{neutral:{}}]}};
  assert.deepEqual(collectNearbyMedia(story,presentation,{sceneId:'one',beatId:'a'}),[{file:'assets/bg.webp',primary:true},{file:'assets/person.webp',primary:false},{file:'assets/cg.webp',primary:true}]);
  const {view}=fakeView();
  assert.equal(stageUrl(view,'assets/bg.webp',true,()=> 'portrait.webp'),'https://appassets.androidplatform.net/game/assets/portrait.webp');
  assert.equal(stageUrl(view,'assets/bg.webp',false,()=> 'portrait.webp'),'https://appassets.androidplatform.net/game/assets/bg.webp');
});
test('adaptive reader allows longer phone passage without overfilling smaller landscape',()=>{
  assert.equal(adaptiveReaderLimit(25,800,510,64),251);
  assert.equal(adaptiveReaderLimit(25,390,300,50),126);
  assert.equal(adaptiveReaderLimit(35,800,220,80),141);
  assert.ok(adaptiveReaderLimit(25,120,125,120)>=26);
});
