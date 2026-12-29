// Android only: bounded speculative image decoding. The displayed node owns its
// image; the warm cache owns at most three nearby media and never all story art.
const caches = new WeakMap();
export function createMediaCache(view, {limit=3,maxPixels=7000000} = {}) {
  const entries = new Map();
  let generation = 0, pending = [], busy = false, running = null, lastList = '';
  let loads = 0, hits = 0, evictions = 0;
  const drop = key => { const item=entries.get(key); if(item){entries.delete(key);evictions++;item.image.src='';} };
  const trim = () => {
    let pixels=[...entries.values()].reduce((n,e)=>n+e.pixels,0);
    while(entries.size>limit || pixels>maxPixels){
      const key=entries.keys().next().value;
      pixels-=entries.get(key).pixels;drop(key);
    }
  };
  async function pump() {
    if(busy || view.document.hidden) return;
    busy=true;
    try {
      while(pending.length && !view.document.hidden){
        const {url,version}=pending.shift();
        if(version!==generation || entries.has(url)) continue;
        const image=new view.Image(); running=image;
        try {
          image.decoding='async';image.src=url;loads++;
          await image.decode();
          if(version===generation && image.naturalWidth*image.naturalHeight<=maxPixels){
            entries.set(url,{image,pixels:image.naturalWidth*image.naturalHeight});trim();
          } else image.src='';
        } catch {image.src='';}
        finally {running=null;}
      }
    } finally {busy=false;}
  }
  return {
    schedule(urls) {
      const list=[...new Set(urls)].slice(0,limit);
      const signature=JSON.stringify(list);if(signature===lastList)return;
      lastList=signature;generation++;
      for(const key of entries.keys()) if(!list.includes(key)) drop(key);
      pending=list.filter(url=>!entries.has(url)).map(url=>({url,version:generation}));
      const start=()=>void pump();
      if(view.requestIdleCallback) view.requestIdleCallback(start,{timeout:120});
      else view.setTimeout(start,20);
    },
    take(url) {const item=entries.get(url);if(item){hits++;entries.delete(url);return item.image;}return null;},
    clear(){generation++;pending=[];lastList='';for(const key of entries.keys())drop(key);if(running)running.src='';},
    stats(){return {entries:entries.size,pixels:[...entries.values()].reduce((n,e)=>n+e.pixels,0),loads,hits,evictions};}
  };
}
function cache(view){
  if(!caches.has(view)){
    const c=createMediaCache(view);caches.set(view,c);
    view.document.addEventListener('visibilitychange',()=>{if(view.document.hidden)c.clear();});
  }
  return caches.get(view);
}
export function collectNearbyMedia(story,presentation,position) {
  const byId=new Map(story.scenes.map(s=>[s.id,s]));
  const scene=byId.get(position.sceneId);
  if(!scene)return [];
  const index=scene.beats.findIndex(b=>b.id===position.beatId);
  if(index<0)return [];
  const ids=[], add = beat => {if(beat&&!ids.includes(beat.id))ids.push(beat.id);};
  const next=scene.beats.slice(index+1,index+4);next.forEach(add);
  if(next.length<3){
    const choices=scene.beats.at(-1)?.choices??[];
    const targets=scene.nextSceneId?[scene.nextSceneId]:choices.map(c=>c.targetSceneId);
    for(const target of targets.slice(0,4))add(byId.get(target)?.beats[0]);
  }
  const result=[];
  for(const id of ids){
    for(const cue of presentation.beats[id]??[]){
      if(cue.neutral) continue;
      if(cue.cg?.mode!=='replace-stage'){
        if(cue.background)result.push({file:presentation.media[cue.background]?.src,primary:!cue.cg});
        for(const p of cue.portraits??[])result.push({file:presentation.media[p.mediaId]?.src,primary:false});
      }
      if(cue.cg)result.push({file:presentation.media[cue.cg.mediaId]?.src,primary:true});
    }
  }
  return result.filter(m=>m.file);
}
export function stageUrl(view,url,primary,sourceFor){
  const absolute=new URL(url,view.document.baseURI);
  if(primary){
    const file=decodeURIComponent(absolute.pathname.split('/').pop());
    const chosen=sourceFor(file,view.innerWidth);
    if(chosen!==file) absolute.pathname=absolute.pathname.slice(0,absolute.pathname.lastIndexOf('/')+1)+encodeURIComponent(chosen);
  }
  return absolute.href;
}
export function warmNearbyStage(view,story,presentation,position,sourceFor,currentCue){
  const current=new Set();
  if(currentCue){
    if(currentCue.cg?.mode!=='replace-stage'){
      if(currentCue.background) current.add(stageUrl(view,presentation.media[currentCue.background].src,!currentCue.cg,sourceFor));
      for(const p of currentCue.portraits??[])current.add(stageUrl(view,presentation.media[p.mediaId].src,false,sourceFor));
    }
    if(currentCue.cg)current.add(stageUrl(view,presentation.media[currentCue.cg.mediaId].src,true,sourceFor));
  }
  const next=collectNearbyMedia(story,presentation,position).map(x=>stageUrl(view,x.file,x.primary,sourceFor)).filter(u=>!current.has(u));
  cache(view).schedule(next);
}
export function takeWarmStageImage(view,url){return cache(view).take(url)??new view.Image();}
// Hold the already-decoded former DOM stage, not a resampled canvas. It is
// detached from the active narrative and cannot intercept taps/keyboard.
export function createAndroidStageContinuity({document:doc,root,maxHoldMs=2200}){
  const view=doc.defaultView;
  let previous=null, current=null, hold=null, timer=null, token=0;
  function clearHold(){
    if(timer!==null)view.clearTimeout(timer);timer=null;
    hold?.remove();hold=null;
  }
  function reset(){token++;clearHold();previous=null;current=null;}
  const ready=images=>images.length>0&&images.every(i=>i.complete&&i.naturalWidth>0);
  function sync(){
    const stage=root.querySelector('.ludory-narrative__stage');
    if(!stage||stage.dataset.neutral||stage.dataset.degraded){reset();return;}
    const images=[...stage.querySelectorAll(':scope > img[data-role]')];
    if(!images.length){reset();return;}
    const signature=JSON.stringify(images.map(i=>i.src));
    if(current?.stage===stage && current.signature===signature)return;
    const mark=++token;current={stage,signature};clearHold();
    if(previous&&previous!==stage&&!ready(images)){
      hold=previous;hold.classList.add('original-stage-hold');
      hold.setAttribute('aria-hidden','true');
      stage.appendChild(hold);
      timer=view.setTimeout(()=>{if(mark===token){clearHold();previous=null;}},maxHoldMs);
    }
    Promise.all(images.map(i=>i.decode?i.decode():Promise.resolve())).then(()=>{
      if(mark!==token||!ready(images)||!stage.isConnected)return;
      clearHold();stage.classList.remove('original-stage-hold');stage.removeAttribute('aria-hidden');previous=stage;
    },()=>{if(mark===token){clearHold();previous=null;}});
  }
  view.addEventListener('resize',reset,{passive:true});
  doc.addEventListener('visibilitychange',()=>{if(doc.hidden)reset();});
  return {sync,reset};
}
export function adaptiveReaderLimit(lineHeight,viewportHeight,computedPanelMax,padding){
  const line=Number.isFinite(lineHeight)&&lineHeight>0?lineHeight:24;
  const available=Math.max(line,Math.min(viewportHeight*.36,computedPanelMax-padding));
  return Math.max(line,Math.min(line*10,Math.floor(available/line)*line))+1;
}
