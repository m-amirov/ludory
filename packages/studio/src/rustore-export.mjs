import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { parse, parseFragment, serialize } from 'parse5';
import { transformSync } from 'esbuild';
import { validateJournalNotes } from './rustore-journal.mjs';
import { canonicalPhysicalDirectory } from '@ludory/core';
import { inspectCandidateForQaStaging, readRegularBytes, safeArchiveName } from '../../release/src/archive.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const template = path.join(HERE, '../rustore/android');
const marker = '// src/f5b2-platform-entry.js';
const sdkImport = /^import \{ ([\w, ]+) \} from ["']\.\.\/assets\/ludory-yandex\.js["'];\s*$/m;

export function deriveRuStoreBundle(source, portraitMap = {}, journalNotes = []) {
  const markerIndex = source.lastIndexOf(marker);
  if (markerIndex <= 0 || !source.slice(markerIndex).includes('startNarrative(') ||
      !source.slice(markerIndex).includes('createYandexConnector')) throw new Error('RuStore compiler contract not recognized');
  let prefix = source.slice(0, markerIndex);
  const imp = prefix.match(sdkImport);
  if (!imp || !imp[1].split(',').map(s=>s.trim()).includes('createYandexConnector') ||
      imp[1].split(',').some(s=>!/^createYandex(?:Connector|Lifecycle|PlayerStorage|Ads)$/.test(s.trim()))) {
    throw new Error('RuStore platform SDK import contract not recognized');
  }
  prefix = prefix.replace(sdkImport, '');
  // The known authored reader pager sets nativeAdvancePending before enqueue.
  // onPause clears the Core input queue. A dropped, uncommitted click must not
  // lock the pager forever. Only adapt that exact UI module in the derived
  // Android output; the authored source and graph remain untouched.
  const pagerMarker = '// src/ui/reader-pagination.js';
  const pagerAt = prefix.indexOf(pagerMarker);
  if (pagerAt >= 0) {
    const next = prefix.indexOf('\n// src/', pagerAt + pagerMarker.length);
    const end = next < 0 ? prefix.length : next;
    const pager = prefix.slice(pagerAt, end);
    const pending = 'let nativeAdvancePending = false;';
    if (pager.includes(pending)) {
      if (pager.split(pending).length !== 2 || !pager.includes('function installReaderPagination(')) throw new Error('RuStore pager resume contract ambiguous');
      let adapted = pager.replace(pending, pending+'\n  doc.addEventListener("ludory:android-resume", () => { nativeAdvancePending = false; });');
      const oldLimit='const limit = Number.isFinite(lineHeight) && lineHeight > 0 ? lineHeight * 5 + 1 : 140;';
      if(adapted.includes(oldLimit)){
        adapted=adapted.replace(oldLimit,'const ps=doc.defaultView.getComputedStyle(panel);\n      const limit=adaptiveReaderLimit(lineHeight,doc.defaultView.innerHeight,parseFloat(ps.maxHeight)||doc.defaultView.innerHeight*.6,(parseFloat(ps.paddingTop)||0)+(parseFloat(ps.paddingBottom)||0));');
      }
      prefix = prefix.slice(0,pagerAt)+adapted+prefix.slice(end);
    }
  }
  // Recognized author shell: choose responsive primary image before assigning src,
  // reuse prefetched decoded DOM nodes and retain the previous DOM stage (no canvas).
  if(prefix.includes('function originalCgSource(')&&prefix.includes('function createStageContinuity(')){
    const patch=(oldText,newText)=>{
      if(prefix.split(oldText).length!==2)throw new Error('RuStore mobile performance contract changed: '+oldText.slice(0,40));
      prefix=prefix.replace(oldText,newText);
    };
    patch('const source = ORIGINAL_CG_RESPONSIVE_SOURCES[desktop];\n  return viewportWidth <= 680 && source?.portrait ? source.portrait : desktop;',
      'const source = ORIGINAL_CG_RESPONSIVE_SOURCES[desktop];\n  return viewportWidth <= 680 ? (RU_STORE_PORTRAITS[desktop] ?? source?.portrait ?? desktop) : desktop;');
    patch('if (ORIGINAL_CG_RESPONSIVE_SOURCES[mediaFile]) return mediaFile;',
      'if (RU_STORE_PORTRAITS[mediaFile] || ORIGINAL_CG_RESPONSIVE_SOURCES[mediaFile]) return mediaFile;\n  const override=Object.keys(RU_STORE_PORTRAITS).find(key=>RU_STORE_PORTRAITS[key]===mediaFile);if(override)return override;');
    patch('if (viewportWidth > 680 || !source) return "desktop";','if(viewportWidth<=680&&RU_STORE_PORTRAITS[desktop])return "portrait";\n  if (viewportWidth > 680 || !source) return "desktop";');
    patch('A = `${t2}:${E.beatId}:${g?.id ?? ""}`;',
      'A=JSON.stringify([t2,g?.neutral??null,g?.cg??null,g?.background??null,g?.portraits??[]]);');
    patch('if (ie && te === A) return { stage: ie, cue: g };',
      'if(ie&&te===A){ie.dataset.variantId=g?.id??"";if(g&&!g.neutral)warmNearbyStage(u.ownerDocument.defaultView,e,m,E,originalCgSource,g);return {stage:ie,cue:g};}');
    patch('let V = b("img", void 0, `ludory-narrative__${I}`);',
      'const initialMedia=decodeURIComponent(U.pathname.split("/").pop());\n      U = new URL(stageUrl(u.ownerDocument.defaultView,U.href,I==="cg"||(I==="background"&&!g.cg),originalCgSource));\n      let V=takeWarmStageImage(u.ownerDocument.defaultView,U.href);V.className=`ludory-narrative__${I}`;\n      if(I==="cg"||(I==="background"&&!g.cg)) V.dataset.originalCgDesktopMedia=initialMedia;');
    patch('V.setAttribute("src", U.href), V.setAttribute("alt",','(V.src!==U.href&&V.setAttribute("src", U.href)), V.setAttribute("alt",');
    patch('return g.cg && d("cg", g.cg.mediaId), { stage: j, cue: g };','g.cg && d("cg", g.cg.mediaId);\n    warmNearbyStage(u.ownerDocument.defaultView,e,m,E,originalCgSource,g);\n    return { stage: j, cue: g };');
    patch('const image = stage?.querySelector(".ludory-narrative__cg") || stage?.querySelector(".ludory-narrative__background");',
      'const image = stage?.querySelector(":scope > .ludory-narrative__cg") || stage?.querySelector(":scope > .ludory-narrative__background");');
    patch('const stageContinuity = createStageContinuity({ document: doc, root });','const stageContinuity = createAndroidStageContinuity({ document: doc, root });');
    // Keep the responsive desktop hint for Android-added art.
    patch('sourceFile === hintedDesktop || sourceFile === hintedSource?.portrait','sourceFile === hintedDesktop || sourceFile === hintedSource?.portrait || sourceFile === RU_STORE_PORTRAITS[hintedDesktop]');
  } else if(Object.keys(portraitMap).length) throw new Error('RuStore portrait override requires recognized responsive shell');
  if(journalNotes.length){
    validateJournalNotes(journalNotes);
    const from=prefix.indexOf('  function je(E) {');
    const end=prefix.indexOf('\n  function H(',from);
    if(from<0||end<=from)throw new Error('RuStore author journal renderer contract not recognized');
    const section=prefix.slice(from,end);
    const marker='    let p = false;';
    if(section.split(marker).length!==2||!section.includes('v.state.narrative')||!section.includes('ludory-narrative__journal'))throw new Error('RuStore journal hook ambiguous');
    prefix=prefix.slice(0,from)+section.replace(marker,'    let p = renderAndroidJournal(T,v.state.narrative,t2,RU_STORE_JOURNAL);')+prefix.slice(end);
  }
  if (!/\bfunction startNarrative\s*\(/.test(prefix) || !/\bstory_exports\b/.test(prefix) ||
      /\b(?:YaGames|createYandex\w*|GameplayAPI|LoadingAPI)\b|ludory-yandex\.js|\/sdk\.js/.test(prefix)) {
    throw new Error('RuStore residual platform SDK or authored launcher contract');
  }
  // Existing platform export bundles contain no further JS dependencies. Check syntax
  // rather than copying arbitrary modules or executing the input.
  const normalized = transformSync(prefix, {loader:'js',format:'esm',minifyWhitespace:true,legalComments:'none'}).code;
  if (/(?:^|[;{}])import(?:\s|["'{])|\bimport\s*\(/m.test(normalized)) {
    throw new Error('RuStore foreign executable platform dependency');
  }
  return prefix + '\nimport { installRuStoreNarrative } from "./rustore-runtime.mjs";\n' +
    'import { stageUrl, takeWarmStageImage, warmNearbyStage, createAndroidStageContinuity, adaptiveReaderLimit } from "./rustore-media.mjs";\n' +
    'const RU_STORE_PORTRAITS = '+JSON.stringify(portraitMap)+';\n' +
    'import { compileJournalNotes, renderAndroidJournal } from "./rustore-journal.mjs";\n' +
    'const RU_STORE_JOURNAL = compileJournalNotes(story_exports.graphData, '+JSON.stringify(journalNotes)+');\n' +
    'void installRuStoreNarrative({ startNarrative, authoredStory: story_exports }).catch(() => {});\n';
}

function deriveHtml(bytes) {
  const doc = parse(bytes.toString('utf8'));
  const root = doc.childNodes.find(n => n.tagName === 'html');
  const head = root?.childNodes.find(n => n.tagName === 'head');
  if (!head) throw new Error('RuStore HTML head not found');
  let sdk = 0, launcher = 0;
  function walk(n) {
    for (const child of [...(n.childNodes ?? [])]) {
      if (child.tagName === 'script') {
        const a = Object.fromEntries(child.attrs.map(x => [x.name,x.value]));
        if (a.src === '/sdk.js' && !child.childNodes?.length) {
          n.childNodes.splice(n.childNodes.indexOf(child),1); sdk++; continue;
        }
        if (a.src === 'src/main.js' && a.type === 'module' && !child.childNodes?.length) launcher++;
        else throw new Error('RuStore unexpected executable HTML resource');
      }
      if (child.tagName === 'base' || child.tagName === 'iframe' || child.tagName === 'object' ||
          child.tagName === 'meta' && child.attrs.some(x=>x.name==='http-equiv')) {
        throw new Error('RuStore unsafe HTML resource');
      }
      walk(child);
    }
  }
  walk(doc);
  if (sdk !== 1 || launcher !== 1) throw new Error('RuStore candidate HTML contract not recognized');
  const csp = parseFragment(`<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'">`).childNodes[0];
  csp.parentNode = head; head.childNodes.unshift(csp);
  return Buffer.from(serialize(doc));
}

function sameInventory(files, receipt) {
  if (!Array.isArray(receipt) || files.length !== receipt.length) return false;
  const m = new Map(receipt.map(f => [f.path,f]));
  return m.size === files.length && files.every(f=>{
    const v=m.get(f.path);
    return v && v.size === f.size && v.sha256 === f.sha256;
  });
}
function outputPath(output, inputPaths) {
  if (typeof output !== 'string' || !output.trim()) throw new Error('RuStore new output directory required');
  const absolute = path.resolve(output);
  const parent = canonicalPhysicalDirectory(path.dirname(absolute));
  const result = path.join(parent,path.basename(absolute));
  if (fs.existsSync(result) || inputPaths.some(p => path.resolve(p) === result)) throw new Error('RuStore output exists');
  return result;
}
function validateOptions({applicationId,versionCode,versionName}) {
  if (!/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*){1,}$/.test(applicationId ?? '')) throw new Error('Invalid Android application id');
  if (!Number.isInteger(versionCode) || versionCode < 1 || versionCode > 2100000000) throw new Error('Invalid Android version code');
  if (versionName !== undefined && !/^[a-zA-Z0-9._+-]{1,60}$/.test(versionName)) throw new Error('Invalid Android version name');
}
const xml = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&apos;");
function rootTemplate(name) { return fs.readFileSync(path.join(template,name),'utf8'); }
function write(root, relative, bytes, inventory) {
  const destination = path.join(root,...relative.split('/'));
  fs.mkdirSync(path.dirname(destination),{recursive:true});
  fs.writeFileSync(destination,bytes,{flag:'wx'});
  const data = fs.readFileSync(destination);
  if (sha(data) !== sha(Buffer.from(bytes))) throw new Error('RuStore output byte verification failed');
  inventory.push({path:relative,size:data.length,sha256:sha(data)});
}

async function sourceUpgrades({pairedReceipt,sourceDirectory,archive,quality}) {
  if (pairedReceipt === undefined && sourceDirectory === undefined) return new Map();
  if (!pairedReceipt || !sourceDirectory) throw new Error('HQ source directory and paired receipt must be supplied together');
  if (!Number.isInteger(quality) || quality < 80 || quality > 100) throw new Error('HQ WebP quality must be 80..100');
  const root = canonicalPhysicalDirectory(sourceDirectory);
  const pair = JSON.parse(readRegularBytes(pairedReceipt,16*1024*1024));
  const c = pair.candidates?.find(x=>x.target==='yandex-games' && x.archiveSha256===archive.sha256);
  if (!c || !sameInventory(archive.files,c.files) || !Array.isArray(c.assetDerivations) || !Array.isArray(pair.sourceFiles)) throw new Error('HQ source receipt not bound to candidate');
  const source = new Map(pair.sourceFiles.map(f=>[f.path,f]));
  const derived = new Map(archive.files.map(f=>[f.path,f]));
  const output = new Map();
  for (const a of c.assetDerivations) {
    const s = source.get(a.sourcePath), d=derived.get(a.derivedPath);
    // Paths must be validated before reading an author source file.
    if (!a.sourcePath.startsWith('assets/') || !a.derivedPath.startsWith('assets/') ||
        !a.sourcePath.endsWith('.png') || a.derivedPath!==a.sourcePath.replace(/\.png$/,'.webp') ||
        !s || !d || s.sha256!==a.sourceSha256 || s.size!==a.sourceSize ||
        d.sha256!==a.derivedSha256 || d.size!==a.derivedSize || output.has(a.derivedPath)) throw new Error('HQ derivation is not source-bound');
    safeArchiveName(a.sourcePath); safeArchiveName(a.derivedPath);
    const original = readRegularBytes(path.join(root,a.sourcePath),32*1024*1024);
    if (original.length!==a.sourceSize || sha(original)!==a.sourceSha256) throw new Error('HQ original changed: '+a.sourcePath);
    output.set(a.derivedPath,{...a,sourceFile:path.join(root,a.sourcePath)});
  }
  return output;
}


async function checkedReuse({reuseDirectory,archive,upgrades,quality}) {
  if (reuseDirectory === undefined) return new Map();
  if (!upgrades.size) throw new Error('RuStore HQ reuse requires pinned original source');
  const root=canonicalPhysicalDirectory(reuseDirectory);
  const old=JSON.parse(readRegularBytes(path.join(root,'rustore.export.json'),16*1024*1024));
  if (old.status!=='ANDROID_PROJECT_BUILT' || old.sourceArchiveSha256!==archive.sha256 ||
      old.quality!==quality || old.highQualityOriginals!==upgrades.size ||
      !Array.isArray(old.mediaDerivations) || !Array.isArray(old.writes)) throw new Error('RuStore reuse receipt differs from HQ plan');
  const prior=new Map(old.mediaDerivations.map(x=>[x.path,x]));
  const inventory=new Map(old.writes.map(x=>[x.path,x]));
  if (prior.size!==upgrades.size) throw new Error('RuStore reuse duplicate or missing media');
  const verified=new Map();
  for(const [name,source] of upgrades){
    const row=prior.get(name), member=inventory.get('app/src/main/assets/game/'+name);
    if(!row||!member||row.originalSha256!==source.sourceSha256||row.width!==source.width||row.height!==source.height||
       row.quality!==quality||member.size!==row.size||member.sha256!==row.derivedSha256) throw new Error('RuStore reuse derivation mismatch: '+name);
    const filename=path.join(root,'app/src/main/assets/game',name);
    const data=readRegularBytes(filename,32*1024*1024);
    if(data.length!==row.size||sha(data)!==row.derivedSha256) throw new Error('RuStore reuse bytes differ from receipt: '+name);
    const m=await sharp(data,{failOn:'error'}).metadata();
    if(m.format!=='webp'||m.width!==source.width||m.height!==source.height) throw new Error('RuStore reuse dimensions mismatch: '+name);
    verified.set(name,{filename,row});
  }
  return verified;
}
async function readPortraitOverrides(filename, archive) {
  const result=new Map();
  if(filename===undefined)return result;
  const manifest=JSON.parse(readRegularBytes(filename,1024*1024));
  if(!Array.isArray(manifest)||manifest.length>100)throw new Error('RuStore portrait manifest must be an array of at most 100 records');
  const root=canonicalPhysicalDirectory(path.dirname(path.resolve(filename)));
  for(const entry of manifest){
    if(!entry||!/^assets\/[a-zA-Z0-9._-]+\.webp$/.test(entry.desktop??'')||
       !/^assets\/[a-zA-Z0-9._-]+\.webp$/.test(entry.portrait??'')||
       !/^[a-zA-Z0-9._-]+\.png$/.test(entry.source??'')||
       !/^[a-f0-9]{64}$/.test(entry.sha256??'')||!archive.fileContents.has(entry.desktop)||
       archive.fileContents.has(entry.portrait)||result.has(entry.desktop)||
       [...result.values()].some(x=>x.portrait===entry.portrait))throw new Error('Invalid RuStore portrait override');
    const data=readRegularBytes(path.join(root,entry.source),32*1024*1024);
    if(sha(data)!==entry.sha256)throw new Error('RuStore portrait override hash mismatch');
    const info=await sharp(data,{failOn:'error',limitInputPixels:64*1024*1024}).metadata();
    if(info.format!=='png'||info.height/info.width<1.6||info.height<1200||info.width<650)throw new Error('RuStore portrait override requires a genuine high-resolution portrait PNG');
    const bytes=await sharp(data,{failOn:'error'}).webp({quality:92,effort:2}).toBuffer();
    result.set(entry.desktop,{portrait:entry.portrait,bytes,sourceSha256:entry.sha256,width:info.width,height:info.height});
  }
  return result;
}

export function demoActivity(source) {
  // Git on Windows can materialize Java templates with CRLF. Normalize only
  // this derived demo source before exact, uniqueness-checked anchor editing.
  source=source.replace(/\r\n/g,'\n');
  function replace(from,to) {
    if(source.split(from).length!==2)throw new Error('RuStore demo native adapter template drift');
    source=source.replace(from,to);
  }
  replace('    private WebView web;','    private WebView web;\n    private DemoAdsController demoAds;');
  replace('        setContentView(web);\n        web.loadUrl(PAGE);',
    '        setContentView(web);\n        demoAds=new DemoAdsController(this,web);\n        demoAds.setForeground(foreground);\n        web.loadUrl(PAGE);');
  replace('if(allowedPage(Uri.parse(url))) signalLifecycle();','if(allowedPage(Uri.parse(url))) { signalLifecycle(); if(demoAds!=null)demoAds.attach(); }');
  replace('if(web==w) {setContentView(new View(MainActivity.this));w.destroy();web=null;}',
    'if(web==w) {if(demoAds!=null){demoAds.dispose();demoAds=null;}setContentView(new View(MainActivity.this));w.destroy();web=null;}');
  replace('foreground=true;if(web!=null)','foreground=true;if(demoAds!=null)demoAds.setForeground(true);if(web!=null)');
  replace('foreground=false;signalLifecycle();','foreground=false;if(demoAds!=null)demoAds.setForeground(false);signalLifecycle();');
  replace('protected void onDestroy(){if(web!=null)','protected void onDestroy(){if(demoAds!=null){demoAds.dispose();demoAds=null;}if(web!=null)');
  return source;
}
export function validateProductionAdConfig(config,{applicationId,archiveSha256}={}) {
  if(!config||config.schemaVersion!==1||config.applicationId!==applicationId||
     config.sourceArchiveSha256!==archiveSha256||config.provider!=='yandex-mobile-ads'||
     !/^R-M-[1-9][0-9]{0,13}-[1-9][0-9]{0,9}$/.test(config.interstitialUnitId??'')||
     config.nonPersonalized!==true||!Number.isInteger(config.ageRating)||![12,16,18].includes(config.ageRating)||
     config.adContentAgeRating!==config.ageRating||typeof config.privacyPolicyUrl!=='string')throw new Error('Production ad config requires a bound, approved RSYA block and policy');
  let url;
  try{url=new URL(config.privacyPolicyUrl);}catch{throw new Error('Production privacy policy URL invalid');}
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||!url.hostname.includes('.')||
     /^(localhost|127\.|0\.|192\.168\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(url.hostname))throw new Error('Production privacy policy requires public HTTPS');
  return Object.freeze({...config,privacyPolicyUrl:url.href});
}
function demoManifest(source) {
  return source.replace('xmlns:android="http://schemas.android.com/apk/res/android">','xmlns:android="http://schemas.android.com/apk/res/android" xmlns:tools="http://schemas.android.com/tools">\n  <uses-permission android:name="android.permission.INTERNET"/>\n  <uses-permission android:name="com.google.android.gms.permission.AD_ID" tools:node="remove"/>\n  <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" tools:node="remove"/>\n  <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" tools:node="remove"/>')
    .replace('android:supportsRtl="true">','android:supportsRtl="true">\n    <meta-data android:name="com.yandex.mobile.ads.AUTOMATIC_SDK_INITIALIZATION" android:value="false"/>');
}
/** Read-only explicit preview or an independently generated local Android project.
 * The verified narrative candidate remains untouched; no external execution/publishing.
 */
export async function exportRustoreCandidate(options={}) {
  const {archive:archivePath,receipt:receiptPath,applicationId,versionCode,versionName,
    icon,apply=false,quality=92,adsDemo=false}=options;
  if(adsDemo&&options.adsConfig!==undefined)throw new Error('Demo and production ads are mutually exclusive');
  if(adsDemo===true&&!applicationId?.endsWith('.adsdemo'))throw new Error('Demo app ID must end with .adsdemo');
  if(!adsDemo&&applicationId?.endsWith('.adsdemo'))throw new Error('Demo app ID is reserved');
  validateOptions({applicationId,versionCode,versionName});
  const output = outputPath(options.output,[archivePath,receiptPath].filter(Boolean));
  if (options.sourceDirectory) {
    const source = canonicalPhysicalDirectory(options.sourceDirectory);
    const relative = path.relative(source,output);
    if (!relative || (!relative.startsWith('..'+path.sep) && relative !== '..' && !path.isAbsolute(relative))) throw new Error('RuStore output must be outside frozen source directory');
  }
  const archive=inspectCandidateForQaStaging(archivePath,'yandex-games');
  const receipt=JSON.parse(readRegularBytes(receiptPath,4*1024*1024));
  if (receipt.sha256!==archive.sha256 || !sameInventory(archive.files,receipt.files)) throw new Error('RuStore archive differs from build receipt inventory');
  const adConfigBytes=options.adsConfig===undefined?null:readRegularBytes(options.adsConfig,64*1024);
  const production=adConfigBytes?validateProductionAdConfig(JSON.parse(adConfigBytes),{applicationId,archiveSha256:archive.sha256}):null;
  const sdkAds=Boolean(adsDemo||production);
  const manifest=JSON.parse(archive.fileContents.get('ludory.project.json').toString('utf8'));
  const html=deriveHtml(archive.fileContents.get('index.html'));
  let journalNotes=[];
  let journalSourceSha256=null;
  if(options.journalManifest!==undefined){
    const data=readRegularBytes(options.journalManifest,1024*1024);
    const manifest=JSON.parse(data);
    if(manifest.schemaVersion!==1||manifest.sourceArchiveSha256!==archive.sha256)throw new Error('RuStore journal manifest not bound to authored archive');
    journalNotes=validateJournalNotes(manifest.notes);
    journalSourceSha256=sha(data);
  }
  const portraits=await readPortraitOverrides(options.portraitManifest,archive);
  const portraitMap=Object.fromEntries([...portraits].map(([desktop,row])=>[path.basename(desktop),path.basename(row.portrait)]));
  let js=deriveRuStoreBundle(archive.fileContents.get('src/main.js').toString('utf8'),portraitMap,journalNotes);
  if(adsDemo)js=js.replace('import { installRuStoreNarrative }','import { installRuStoreNarrative, createNativeDemoAdProvider }').replace('authoredStory: story_exports }','authoredStory: story_exports, adProvider: createNativeDemoAdProvider(window) }');
  if(production)js=js.replace('import { installRuStoreNarrative }','import { installRuStoreNarrative, createNativeProductionAdProvider }').replace('authoredStory: story_exports }','authoredStory: story_exports, adProvider: createNativeProductionAdProvider(window) }');
  const upgrades=await sourceUpgrades({...options,archive,quality});
  const reused=await checkedReuse({...options,archive,upgrades,quality});
  if (icon!==undefined && (!archive.fileContents.has(icon) || !/\.(?:png|webp|jpe?g)$/.test(icon))) throw new Error('Approved icon asset absent from candidate');
  const report={schemaVersion:1,target:'rustore',status:'READY',output,sourceArchiveSha256:archive.sha256,projectId:manifest.id,
    applicationId,versionCode,versionName:versionName??manifest.version,sourceMemberCount:archive.files.length,
    highQualityOriginals:upgrades.size,reusedHighQuality:reused.size,quality:upgrades.size?quality:null,ads:adsDemo?'YANDEX_DEMO_ONLY':production?'YANDEX_PRODUCTION_CONFIGURED':'NO_ADS',releaseReady:false,publicationAllowed:false,
    portraitOverrides:[...portraits].map(([desktop,row])=>({desktop,path:row.portrait,sourceSha256:row.sourceSha256,width:row.width,height:row.height,size:row.bytes.length,sha256:sha(row.bytes)})),
    journal:{notes:journalNotes.length,sourceSha256:journalSourceSha256},
    adConfigSha256:adConfigBytes?sha(adConfigBytes):null,
    androidDeviceQa:'NOT_RUN',writes:[]};
  if (!apply) return report;
  fs.mkdirSync(output); // Exclusive; never overwrite existing project.
  const inventory=[];
  const mediaReceipt=[];
  const web='app/src/main/assets/game/';
  for(const entry of archive.files){
    if (entry.path==='assets/ludory-yandex.js') continue;
    let bytes=archive.fileContents.get(entry.path);
    const original=upgrades.get(entry.path);
    if (original) {
      // Read and hash again immediately before conversion to close source-plan races.
      const source=readRegularBytes(original.sourceFile,32*1024*1024);
      if (source.length!==original.sourceSize || sha(source)!==original.sourceSha256) throw new Error('HQ source changed during materialization');
      const meta=await sharp(source,{failOn:'error',limitInputPixels:64*1024*1024}).metadata();
      if (meta.format!=='png' || meta.width!==original.width || meta.height!==original.height) throw new Error('HQ dimensions differ from pinned source');
            const cached=reused.get(entry.path);
      if(cached){
        bytes=readRegularBytes(cached.filename,32*1024*1024);
        if(bytes.length!==cached.row.size||sha(bytes)!==cached.row.derivedSha256) throw new Error('RuStore reused bytes changed');
      }else bytes=await sharp(source,{failOn:'error',limitInputPixels:64*1024*1024}).webp({quality,effort:2}).toBuffer();
      const outMeta=await sharp(bytes).metadata();
      if (outMeta.width!==meta.width || outMeta.height!==meta.height) throw new Error('HQ dimensions changed');
      mediaReceipt.push({path:entry.path,originalSha256:original.sourceSha256,derivedSha256:sha(bytes),width:meta.width,height:meta.height,size:bytes.length,quality});
    } else if (entry.path==='index.html') bytes=html;
    else if (entry.path==='src/main.js') bytes=Buffer.from(js);
    else if (entry.path==='ludory.project.json') bytes=Buffer.from(JSON.stringify({...manifest,targets:['rustore']},null,2));
    write(output,web+entry.path,bytes,inventory);
  }
  for(const row of portraits.values())write(output,web+row.portrait,row.bytes,inventory);
  write(output,web+'src/rustore-journal.mjs',fs.readFileSync(path.join(HERE,'rustore-journal.mjs')),inventory);
  write(output,web+'src/rustore-media.mjs',fs.readFileSync(path.join(HERE,'rustore-media.mjs')),inventory);
  write(output,web+'src/rustore-runtime.mjs',fs.readFileSync(path.join(HERE,'rustore-runtime.mjs')),inventory);
  for(const name of ['settings.gradle','build.gradle','gradle.properties','app/src/main/java/org/ludory/rustore/MainActivity.java']) {
    let contents=rootTemplate(name);
    if(sdkAds&&name==='settings.gradle') contents=contents.replace('repositories { google(); mavenCentral() }', 'repositories { google(); mavenCentral(); maven { url = uri("https://ads.maven.yandex.net/"); content { includeGroup("com.yandex.android"); includeGroupAndSubgroups("com.yandex.ads") } } }');
    if(sdkAds&&name.endsWith('MainActivity.java')){contents=demoActivity(contents);if(production)contents=contents.replaceAll('DemoAdsController','ProductionAdsController').replaceAll('demoAds','productionAds');}
    write(output,name,contents,inventory);
  }
  const gradle=rootTemplate('app/build.gradle')
    .replace('@APPLICATION_ID@',applicationId).replace('@VERSION_CODE@',String(versionCode)).replace('@VERSION_NAME@',report.versionName);
  write(output,'app/build.gradle',gradle+(adsDemo?'\n// Demo is never produced in a release variant.\nandroidComponents { beforeVariants(selector().withBuildType("release")) { variant -> variant.enable = false } }\ndependencies { implementation "com.yandex.android:mobileads:8.8.1" }\n':production?'\n// Production ad credentials never enter a debug variant.\nandroidComponents { beforeVariants(selector().withBuildType("debug")) { variant -> variant.enable = false } }\ndependencies { implementation "com.yandex.android:mobileads:8.8.1" }\n':''),inventory);
  const hasIcon=icon!==undefined;
  const title=(manifest.title.ru??manifest.title.en??Object.values(manifest.title)[0])+(adsDemo?' [DEMO]':'');
  let androidManifest=rootTemplate('app/src/main/AndroidManifest.xml')
        .replace('@APP_LABEL@',xml(title)).replace('@ICON@',hasIcon?' android:icon="@drawable/ludory_icon"':'');
  if(sdkAds)androidManifest=demoManifest(androidManifest);
  if(production)androidManifest=androidManifest.replace('<!-- No Internet permission, ad SDK, personal-data permission, deep link or dynamic content. -->',
    '<uses-permission android:name="com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE" tools:node="remove"/>\n  <!-- Offline game; optional advertising network access only after opt-in. -->');
  if(adsDemo){
    write(output,'app/src/main/java/org/ludory/rustore/DemoAdsController.java',rootTemplate('../android-demo/DemoAdsController.java'),inventory);
  }
  if(production)write(output,'app/src/main/java/org/ludory/rustore/ProductionAdsController.java',
    rootTemplate('../android-production/ProductionAdsController.java')
      .replace('@AD_UNIT@',JSON.stringify(production.interstitialUnitId))
      .replace('@PRIVACY_URL@',JSON.stringify(production.privacyPolicyUrl)),inventory);
  if(production)write(output,'app/src/main/java/org/ludory/rustore/ProductionAdFrequency.java',rootTemplate('../android-production/ProductionAdFrequency.java'),inventory);
  if(production)write(output,'app/src/main/assets/YANDEX-MOBILE-ADS-NOTICE.txt',
    'Создано с использованием Yandex Mobile Ads SDK\nMade with Yandex Mobile Ads SDK\nhttps://yandex.ru/legal/mobileads_sdk_agreement/ru\n',inventory);
  write(output,'app/src/main/AndroidManifest.xml',androidManifest,inventory);
  if (hasIcon) {
    const image=await sharp(archive.fileContents.get(icon),{failOn:'error'}).resize(192,192,{fit:'contain',background:'#142432'}).png().toBuffer();
    write(output,'app/src/main/res/drawable-nodpi/ludory_icon.png',image,inventory);
  }
  const done={...report,status:'ANDROID_PROJECT_BUILT',writes:inventory,mediaDerivations:mediaReceipt,
    packagedWebBytes:inventory.filter(x=>x.path.startsWith(web)).reduce((n,x)=>n+x.size,0)};
  fs.writeFileSync(path.join(output,'rustore.export.json'),JSON.stringify(done,null,2),{flag:'wx'});
  return done;
}
