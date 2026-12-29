import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { zipSync } from 'fflate';
import sharp from 'sharp';
import { runCli } from '../src/cli.mjs';
import { inspectYandexArchive } from '@ludory/release';
import { exportRustoreCandidate, deriveRuStoreBundle, demoActivity, validateProductionAdConfig } from '../src/rustore-export.mjs';
import { createAdGateway, wireLifecycle, createNativeDemoAdProvider, createNativeProductionAdProvider } from '../src/rustore-runtime.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const bundle = '// src/f5b2-platform-entry.js\nimport { createYandexConnector } from "../assets/ludory-yandex.js";\n\n// src/main.js\nasync function startNarrative() {}\nconst story_exports = {};\n// src/f5b2-platform-entry.js\nvoid startNarrative({ platform: createYandexConnector() });\n';
function fixture(t, changes = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ludory-rustore-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = {
    'index.html': '<!doctype html><html><head><title>Game</title><script src="/sdk.js"></script></head><body><main id="game"></main><script type="module" src="src/main.js"></script></body></html>',
    'ludory.project.json': JSON.stringify({ schemaVersion: 1, id: 'zip-game', version: '0.1.0', title: { en: 'ZIP game', ru: 'Игра' }, engine: 'web', targets: ['yandex-games'] }),
    'assets/ludory-yandex.js': '/* generated runtime */',
    'src/main.js': bundle,
    'assets/icon.png': 'PNG bytes',
    ...changes,
  };
  const archive = path.join(root, 'candidate.zip');
  fs.writeFileSync(archive, Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k,v])=>[k,Buffer.from(v)])), {level:0})));
  const snapshot = inspectYandexArchive(archive);
  const receipt = path.join(root, 'receipt.json');
  fs.writeFileSync(receipt, JSON.stringify({archivePath:archive,sha256:snapshot.sha256,files:snapshot.files}));
  const output = path.join(root,'native');
  return { root, archive, receipt, output, applicationId:'ru.example.zippedgame', versionCode:1 };
}

test('preview writes nothing; apply generates an offline native Android project, preserves assets and strips web SDK', async t => {
  const cfg = fixture(t);
  const original = sha(fs.readFileSync(cfg.archive));
  const result = await exportRustoreCandidate(cfg);
  assert.equal(result.status,'READY');
  assert.equal(fs.existsSync(cfg.output),false);
  const done = await exportRustoreCandidate({...cfg,apply:true});
  assert.equal(done.status,'ANDROID_PROJECT_BUILT');
  assert.equal(done.releaseReady,false);
  assert.equal(done.publicationAllowed,false);
  const dir=path.join(cfg.output,'app/src/main/assets/game');
  assert.equal(fs.readFileSync(path.join(dir,'assets/icon.png'),'utf8'),'PNG bytes');
  assert.equal(fs.existsSync(path.join(dir,'assets/ludory-yandex.js')),false);
  const js=fs.readFileSync(path.join(dir,'src/main.js'),'utf8');
  assert.doesNotMatch(js,/createYandex|YaGames|ludory-yandex/);
  assert.match(js,/installRuStoreNarrative/);
  assert.match(fs.readFileSync(path.join(dir,'src/rustore-runtime.mjs'),'utf8'),/LudoryRuStore/);
  const html=fs.readFileSync(path.join(dir,'index.html'),'utf8');
  assert.doesNotMatch(html,/\/sdk\.js/);
  assert.match(html,/Content-Security-Policy/i);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'ludory.project.json'),'utf8')).targets[0],'rustore');
  assert.doesNotMatch(fs.readFileSync(path.join(cfg.output,'app/src/main/AndroidManifest.xml'),'utf8'),/android.permission.INTERNET/);
  assert.equal(sha(fs.readFileSync(cfg.archive)),original);
  await assert.rejects(exportRustoreCandidate({...cfg,apply:true}),/output|exists/i);
});

test('rejects altered receipts and unknown or residual executable SDK contracts', async t => {
  const cfg=fixture(t);
  const receipt=JSON.parse(fs.readFileSync(cfg.receipt));receipt.files[0].sha256='0'.repeat(64);
  fs.writeFileSync(cfg.receipt,JSON.stringify(receipt));
  await assert.rejects(exportRustoreCandidate({...cfg,apply:true}),/receipt|inventory/i);
  assert.equal(fs.existsSync(cfg.output),false);
  assert.throws(()=>deriveRuStoreBundle('console.log(1)'),/contract/i);
  assert.throws(()=>deriveRuStoreBundle(bundle.replace('const story_exports = {};','const story_exports = {}; const foreign=YaGames;')),/platform|SDK/i);
});

test('NoAds is instantaneous; real providers are capped, hidden or unsafe placements skipped', async () => {
  let time=0, calls=0;
  const empty=createAdGateway({now:()=>time});
  assert.deepEqual(await empty.show({eligible:true}),{shown:false,reason:'NO_ADS'});
  const g=createAdGateway({now:()=>time,provider:{show:async()=>{calls++;return {shown:true}}}});
  time=300000;
  assert.equal((await g.show({eligible:false})).shown,false);
  assert.equal((await g.show({eligible:true})).shown,true);
  time+=60000;
  assert.equal((await g.show({eligible:true})).shown,false);
  time+=240000;
  assert.equal((await g.show({eligible:true})).shown,true);
  time+=300000;
  assert.equal((await g.show({eligible:true})).shown,false);
  assert.equal(calls,2);
});

test('native lifecycle pauses running host, resumes only its own pause and leaves manual pauses intact',()=>{
  let state='RUNNING',p=0,r=0;
  const host={getStatus:()=>state,pause(){p++;state='PAUSED'},resume(){r++;state='RUNNING'}};
  const lifecycle=wireLifecycle(host);
  lifecycle.setActive(false); lifecycle.setActive(false);
  assert.equal(p,1); assert.equal(state,'PAUSED');
  lifecycle.setActive(true); assert.equal(r,1);
  state='PAUSED'; lifecycle.setActive(false); lifecycle.setActive(true);
  assert.equal(r,1);
});

test('HQ conversion verifies source and paired candidate, preserves original dimensions and refuses drift', async t=>{
  const original=await sharp({create:{width:24,height:18,channels:3,background:'#557755'}}).png().toBuffer();
  const low=await sharp(original).resize(12,9).webp({quality:60}).toBuffer();
  const cfg=fixture(t,{'assets/detail.webp':low});
  const dir=path.join(cfg.root,'source');fs.mkdirSync(path.join(dir,'assets'),{recursive:true});
  fs.writeFileSync(path.join(dir,'assets/detail.png'),original);
  const rec=JSON.parse(fs.readFileSync(cfg.receipt));
  const pair=path.join(cfg.root,'pair.json');
  fs.writeFileSync(pair,JSON.stringify({sourceFiles:[{path:'assets/detail.png',sha256:sha(original),size:original.length}],candidates:[{
    target:'yandex-games',archiveSha256:rec.sha256,files:rec.files,
    assetDerivations:[{sourcePath:'assets/detail.png',sourceSha256:sha(original),sourceSize:original.length,
      derivedPath:'assets/detail.webp',derivedSha256:sha(low),derivedSize:low.length,width:24,height:18}]
  }]}));
  const opts={...cfg,sourceDirectory:dir,pairedReceipt:pair,quality:92,apply:true};
  const done=await exportRustoreCandidate(opts);
  assert.equal(done.highQualityOriginals,1);
  const b=fs.readFileSync(path.join(cfg.output,'app/src/main/assets/game/assets/detail.webp'));
  const m=await sharp(b).metadata();assert.equal(m.width,24);assert.equal(m.height,18);
  assert.equal(done.mediaDerivations[0].originalSha256,sha(original));
  assert.equal(sha(fs.readFileSync(path.join(dir,'assets/detail.png'))),sha(original));
    const copy=await exportRustoreCandidate({...opts,output:path.join(cfg.root,'reused'),reuseDirectory:cfg.output});
  assert.equal(copy.reusedHighQuality,1);
  assert.equal(copy.mediaDerivations[0].derivedSha256,done.mediaDerivations[0].derivedSha256);
  fs.writeFileSync(path.join(cfg.output,'app/src/main/assets/game/assets/detail.webp'),'tampered');
  await assert.rejects(exportRustoreCandidate({...opts,output:path.join(cfg.root,'reject-cache'),reuseDirectory:cfg.output}),/reuse bytes/i);
  assert.equal(fs.existsSync(path.join(cfg.root,'reject-cache')),false);
  fs.writeFileSync(path.join(dir,'assets/detail.png'),'changed');
  await assert.rejects(exportRustoreCandidate({...opts,output:path.join(cfg.root,'new')}),/original changed/i);
  assert.equal(fs.existsSync(path.join(cfg.root,'new')),false);
  await assert.rejects(exportRustoreCandidate({...opts,output:path.join(dir,'child')}),/outside frozen source/i);
});

test('Studio command previews verified build and requires explicit apply',async t=>{
  const cfg=fixture(t);
  let stdout='';
  const exit=await runCli(['export','rustore','--archive',cfg.archive,'--receipt',cfg.receipt,'--output',cfg.output,
    '--application-id',cfg.applicationId,'--version-code','1','--json'],{out:v=>stdout+=v,err:v=>stdout+=v});
  assert.equal(exit,0,stdout);
  assert.equal(JSON.parse(stdout).status,'READY');
  assert.equal(fs.existsSync(cfg.output),false);
});

test('ad provider acquires and releases pause exactly once even on no fill or failure',async()=>{
  let t=0,held=0,release=0;
  const g=createAdGateway({now:()=>t,provider:{show:async()=>{throw new Error('no network')}},
    acquirePause:()=>{held++;return ()=>release++}});
  t=300000;
  assert.equal((await g.show({eligible:true})).reason,'OFFLINE_OR_UNAVAILABLE');
  assert.equal(held,1);assert.equal(release,1);
});

test('RuStore derivation repairs only the known reader-pager resume lock',()=>{
  const module='// src/ui/reader-pagination.js\nfunction installReaderPagination({document:doc}) { let nativeAdvancePending = false; }\n';
  const sample=bundle.replace('// src/main.js',module+'// src/main.js');
  const derived=deriveRuStoreBundle(sample);
  assert.match(derived,/ludory:android-resume/);
  assert.match(derived,/nativeAdvancePending = false/);
  assert.equal(derived.includes('void startNarrative({ platform: createYandexConnector() })'),false);
});

test('portrait override rejects mismatched hashes, small images and unrecognized shell before writes', async t=>{
  const cfg=fixture(t,{'assets/landscape.webp':'pinned desktop'});
  const src=path.join(cfg.root,'portrait.png');
  const filename=path.join(cfg.root,'portrait-overrides.json');
  const small=await sharp({create:{width:350,height:700,channels:3,background:'#333'}}).png().toBuffer();
  fs.writeFileSync(src,small);
  const rec={desktop:'assets/landscape.webp',portrait:'assets/new-portrait.webp',source:'portrait.png',sha256:'0'.repeat(64)};
  const write=()=>fs.writeFileSync(filename,JSON.stringify([rec]));
  write();
  await assert.rejects(exportRustoreCandidate({...cfg,portraitManifest:filename,apply:true}),/hash mismatch/);
  rec.sha256=sha(small);write();
  await assert.rejects(exportRustoreCandidate({...cfg,portraitManifest:filename,apply:true}),/high-resolution portrait/);
  const valid=await sharp({create:{width:650,height:1200,channels:3,background:'#333'}}).png().toBuffer();
  fs.writeFileSync(src,valid);rec.sha256=sha(valid);write();
  await assert.rejects(exportRustoreCandidate({...cfg,portraitManifest:filename,apply:true}),/recognized responsive shell/);
  assert.equal(fs.existsSync(cfg.output),false);
});


test('journal manifest is exact-archive-bound and only recognized native journal shell can accept notes', async t=>{
  const cfg=fixture(t);
  const filename=path.join(cfg.root,'journal.json');
  const note={id:'begin',triggers:[{beatId:'first'}],title:{ru:'Начало',en:'Start'},text:{ru:'Запись',en:'Note'}};
  const item={schemaVersion:1,sourceArchiveSha256:'0'.repeat(64),notes:[note]};
  fs.writeFileSync(filename,JSON.stringify(item));
  await assert.rejects(exportRustoreCandidate({...cfg,journalManifest:filename,apply:true}),/not bound to authored archive/);
  item.sourceArchiveSha256=sha(fs.readFileSync(cfg.archive));
  fs.writeFileSync(filename,JSON.stringify(item));
  await assert.rejects(exportRustoreCandidate({...cfg,journalManifest:filename,apply:true}),/journal renderer contract not recognized/);
  assert.equal(fs.existsSync(cfg.output),false);
});

test('demo provider is explicit, isolated, not eligible for release; no network permission in ordinary project',async t=>{
  const cfg=fixture(t);
  await assert.rejects(exportRustoreCandidate({...cfg,adsDemo:true}),/adsdemo/i);
  const done=await exportRustoreCandidate({...cfg,applicationId:cfg.applicationId+'.adsdemo',adsDemo:true,apply:true});
  assert.equal(done.ads,'YANDEX_DEMO_ONLY');
  assert.equal(done.releaseReady,false);assert.equal(done.publicationAllowed,false);
  const manifest=fs.readFileSync(path.join(cfg.output,'app/src/main/AndroidManifest.xml'),'utf8');
  assert.match(manifest,/AUTOMATIC_SDK_INITIALIZATION/);
  assert.match(manifest,/android.permission.INTERNET/);
  const gradle=fs.readFileSync(path.join(cfg.output,'app/build.gradle'),'utf8');
  assert.match(gradle,/com.yandex.android:mobileads:8.8.1/);
  assert.match(gradle,/withBuildType\("release"\)/);
  const native=fs.readFileSync(path.join(cfg.output,'app/src/main/java/org/ludory/rustore/DemoAdsController.java'),'utf8');
  assert.match(native,/demo-interstitial-yandex/);assert.doesNotMatch(native,/addJavascriptInterface/);
  const script=fs.readFileSync(path.join(cfg.output,'app/src/main/assets/game/src/main.js'),'utf8');
  assert.match(script,/createNativeDemoAdProvider/);
});

test('native demo provider only consumes current port request, no-fill never locks host',async()=>{
  const listeners=new Map(),timers=new Map();
  let tid=0,held=0;
  const fake={addEventListener:(k,fn)=>listeners.set(k,fn),removeEventListener:k=>listeners.delete(k),
    setTimeout:fn=>{timers.set(++tid,fn);return tid},clearTimeout:id=>timers.delete(id)};
  const port={sent:[],postMessage(v){this.sent.push(v)},start(){},close(){this.closed=true}};
  const p=createNativeDemoAdProvider(fake);
  let t=0;
  const g=createAdGateway({provider:p,now:()=>t,acquirePause:()=>{held++;return()=>held--}});
  t=300000;
  assert.equal((await g.show({eligible:true})).reason,'NO_FILL');assert.equal(held,0);
  listeners.get('message')({data:'incorrect',ports:[port]});
  assert.equal(p.canShow(),false);
  listeners.get('message')({data:'LUDORY_ADS_DEMO_PORT_V1',ports:[port]});
  port.onmessage({data:'ready:1'});assert.equal(p.canShow(),true);
  const a=g.show({eligible:true});assert.equal(held,1);
  assert.deepEqual(port.sent,['show:1']);
  port.onmessage({data:'result:999:1'});assert.equal(held,1);
  port.onmessage({data:'result:1:0'});
  assert.equal((await a).shown,false);assert.equal(held,0);assert.equal(timers.size,0);
  p.dispose();assert.equal(port.closed,true);assert.equal(p.canShow(),false);
});

test('demo activity accepts Windows CRLF checkout without weakening exact template drift guard',()=>{
  const template=fs.readFileSync(new URL('../rustore/android/app/src/main/java/org/ludory/rustore/MainActivity.java',import.meta.url),'utf8').replace(/\r\n/g,'\n');
  const crlf=template.replace(/\n/g,'\r\n');
  const expected=demoActivity(template);
  assert.equal(demoActivity(crlf),expected);
  assert.match(expected,/demoAds=new DemoAdsController/);
  assert.match(expected,/demoAds\.attach\(\)/);
  assert.throws(()=>demoActivity(crlf.replace('web.loadUrl(PAGE);','web.loadUrl(OTHER_PAGE);')),/template drift/);
  assert.throws(()=>demoActivity(crlf+'\r\n    private WebView web;\r\n'),/template drift/);
});

test('production ads require explicit package/archive-bound config, real-shaped unit, public policy and matched age restriction',async t=>{
  const cfg=fixture(t),archiveHash=sha(fs.readFileSync(cfg.archive));
  const filename=path.join(cfg.root,'ads-fixture.json');
  const ad={schemaVersion:1,applicationId:cfg.applicationId,sourceArchiveSha256:archiveHash,provider:'yandex-mobile-ads',interstitialUnitId:'R-M-123-456',privacyPolicyUrl:'https://example.com/policy',nonPersonalized:true,ageRating:16,adContentAgeRating:16};
  const context={applicationId:cfg.applicationId,archiveSha256:archiveHash};
  assert.throws(()=>validateProductionAdConfig({...ad,interstitialUnitId:'demo-interstitial-yandex'},context),/approved RSYA block/);
  assert.throws(()=>validateProductionAdConfig({...ad,interstitialUnitId:'R-M-0-0'},context),/approved RSYA block/);
  assert.throws(()=>validateProductionAdConfig({...ad,sourceArchiveSha256:'0'.repeat(64)},context),/approved RSYA block/);
  assert.throws(()=>validateProductionAdConfig({...ad,applicationId:'ru.other.app'},context),/approved RSYA block/);
  assert.throws(()=>validateProductionAdConfig({...ad,adContentAgeRating:18},context),/approved RSYA block/);
  assert.throws(()=>validateProductionAdConfig({...ad,privacyPolicyUrl:'https://127.0.0.1/private'},context),/public HTTPS/);
  fs.writeFileSync(filename,JSON.stringify(ad));
  await assert.rejects(exportRustoreCandidate({...cfg,adsDemo:true,adsConfig:filename}),/mutually exclusive/);
  const done=await exportRustoreCandidate({...cfg,adsConfig:filename,apply:true});
  assert.equal(done.ads,'YANDEX_PRODUCTION_CONFIGURED');assert.equal(done.releaseReady,false);assert.equal(done.publicationAllowed,false);
  const gradle=fs.readFileSync(path.join(cfg.output,'app/build.gradle'),'utf8');
  assert.match(gradle,/withBuildType\("debug"\)/);assert.doesNotMatch(gradle,/withBuildType\("release"\)/);
  const manifest=fs.readFileSync(path.join(cfg.output,'app/src/main/AndroidManifest.xml'),'utf8');
  assert.match(manifest,/AUTOMATIC_SDK_INITIALIZATION" android:value="false"/);assert.doesNotMatch(manifest,/\[DEMO\]/);
  assert.match(manifest,/BIND_GET_INSTALL_REFERRER_SERVICE" tools:node="remove"/);
  const native=fs.readFileSync(path.join(cfg.output,'app/src/main/java/org/ludory/rustore/ProductionAdsController.java'),'utf8');
  assert.match(native,/R-M-123-456/);assert.doesNotMatch(native,/demo-interstitial|addJavascriptInterface/);
  assert.match(native,/loader.cancelLoading\(\)/);assert.match(native,/setUserConsent\(false\)/);
  assert.match(native,/preferences.getBoolean\("allowed",false\)/);
  const constructor = native.slice(native.indexOf('ProductionAdsController(Activity'), native.indexOf('private void openPrivacy'));
  assert.doesNotMatch(constructor,/openPrivacy\(|\.show\(|enable\(|initialize\(|loadAd\(/,'fresh launch must not show a dialog or start SDK');
  assert.match(native,/else if\(\x22privacy:ru\x22\.equals\(data\)\|\|\x22privacy:en\x22\.equals\(data\)\)openPrivacy/);
  assert.match(native,/frequency.eligible\(wall\)/);
  assert.match(native,/putLong\("ad_attempt_newer",frequency.newer\(\)\).commit\(\)/);
  assert.ok(fs.existsSync(path.join(cfg.output,'app/src/main/java/org/ludory/rustore/ProductionAdFrequency.java')));
  assert.match(native,/LUDORY_ADS_PRODUCTION_PORT_V1/);
  const script=fs.readFileSync(path.join(cfg.output,'app/src/main/assets/game/src/main.js'),'utf8');
  assert.match(script,/createNativeProductionAdProvider/);
  assert.match(fs.readFileSync(path.join(cfg.output,'app/src/main/assets/YANDEX-MOBILE-ADS-NOTICE.txt'),'utf8'),/Yandex Mobile Ads SDK/);
  assert.match(fs.readFileSync(path.join(cfg.output,'app/src/main/assets/game/src/rustore-runtime.mjs'),'utf8'),/Создано с использованием Yandex Mobile Ads SDK/);
});
test('production MessagePort accepts only production handshake and privacy command, no-fill still releases',async()=>{
  const listeners=new Map(),timers=new Map();
  let tid=0,held=0;
  const fake={addEventListener:(k,fn)=>listeners.set(k,fn),removeEventListener:k=>listeners.delete(k),setTimeout:fn=>{timers.set(++tid,fn);return tid},clearTimeout:id=>timers.delete(id)};
  const port={sent:[],postMessage(v){this.sent.push(v)},start(){},close(){}};
  const p=createNativeProductionAdProvider(fake);
  p.openPrivacy('ru');assert.deepEqual(port.sent,[]);
  listeners.get('message')({data:'LUDORY_ADS_DEMO_PORT_V1',ports:[port]});assert.equal(p.canShow(),false);
  listeners.get('message')({data:'LUDORY_ADS_PRODUCTION_PORT_V1',ports:[port]});
  p.openPrivacy('en');assert.deepEqual(port.sent,['privacy:en']);
  port.onmessage({data:'ready:1'});
  let t=0;const g=createAdGateway({provider:p,now:()=>t,acquirePause:()=>{held++;return()=>held--}});t=300000;
  const attempt=g.show({eligible:true});assert.equal(held,1);assert.deepEqual(port.sent,['privacy:en','show:1']);
  port.onmessage({data:'result:1:0'});assert.equal((await attempt).shown,false);assert.equal(held,0);assert.equal(timers.size,0);
  p.dispose();
});
