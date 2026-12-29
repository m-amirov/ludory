// Platform-neutral ad policy and pause ownership; no ad SDK or network in this module.
export function createAdGateway({ provider = null, now = Date.now, acquirePause = () => () => {} } = {}) {
  const started = now();
  let active = false;
  let attempts = [];
  return Object.freeze({
    async show({ eligible } = {}) {
      if (!provider) return { shown: false, reason: 'NO_ADS' };
      if (typeof provider.canShow === 'function' && !provider.canShow()) return { shown:false, reason:'NO_FILL' };
      const time = now();
      attempts = attempts.filter(n => n > time - 900000);
      if (eligible !== true || active || !Number.isFinite(time) || time - started < 300000 ||
          attempts.length >= 2 || attempts.some(n => time - n < 300000)) {
        return { shown: false, reason: 'PLACEMENT_BLOCKED' };
      }
      active = true;
      attempts.push(time); // Bound even failed requests; providers cannot force a retry.
      let release;
      try {
        release = acquirePause();
        const result = await provider.show();
        return { shown: result?.shown === true, reason: result?.shown === true ? 'SHOWN' : 'NO_FILL' };
      } catch {
        return { shown: false, reason: 'OFFLINE_OR_UNAVAILABLE' };
      } finally { try { release?.(); } finally { active = false; } }
    }
  });
}

export function wireLifecycle(host) {
  let active = true;
  let ownsPause = false;
  let locks = 0;
  function sync() {
    const status = host.getStatus();
    if ((!active || locks) && status === 'RUNNING') {
      host.pause();
      ownsPause = true;
    } else if (active && !locks && ownsPause) {
      ownsPause = false;
      if (status === 'PAUSED') host.resume();
    }
  }
  return Object.freeze({
    setActive(value) { active = value === true; sync(); },
    acquirePause() {
      locks++;
      sync();
      let released = false;
      return () => { if (!released) { released = true; locks--; sync(); } };
    },
  });
}

// Called with the archived authored launcher; the source graph and its media are unchanged.
export function installRuStoreNarrative({ startNarrative, authoredStory, windowObject = globalThis.window, adProvider = null } = {}) {
  const doc = windowObject.document;
  const root = doc.querySelector('#game');
  const status = doc.querySelector('#status');
  let host, lifecycle, stopAds, languageObserver, privacyObserver;
  let foreground = true;
  let activeBeforeHide = true;
  let savingFromLifecycle = false;
  const local = windowObject.localStorage;
  const gameKey = 'ludory:rustore:v1:';
  const safeSave = () => {
    // The launcher disables Save on a failed/corrupt restore. Never overwrite that record.
    if (host && !doc.querySelector('#save')?.disabled && ['RUNNING','PAUSED'].includes(host.getStatus())) {
      savingFromLifecycle = true;
      try { doc.querySelector('#save')?.click(); } finally { savingFromLifecycle = false; }
    }
  };
  const sync = () => {
    const active = foreground && !doc.hidden;
    const resumed = active && !activeBeforeHide;
    if (!active && activeBeforeHide) safeSave();
    activeBeforeHide = active;
    lifecycle?.setActive(active);
    if (resumed) doc.dispatchEvent(new windowObject.Event('ludory:android-resume'));
  };
  const goBack = () => {
    if (!host) return false;
    const settings = doc.querySelector('[data-ui="settings-panel"]');
    if (settings && !settings.hidden) { settings.hidden = true; return true; }
    const menu = doc.querySelector('[data-ui="open-menu"]');
    if (menu && root && !root.inert) { menu.click(); return true; }
    const previous = root?.querySelector('button[data-action="narrative:back"]:not([disabled])');
    if (!menu && previous && !root.inert) { previous.click(); return true; }
    safeSave();
    return false;
  };
  // Do not expose a Java object or connect to a remote host.
  windowObject.LudoryRuStore = Object.freeze({
    lifecycle(value) { foreground = value === true; sync(); },
    goBack,
  });
  const visibility = () => sync();
  // Authored pagination sets a pending flag before dispatch. Never deliver
  // taps while the native Activity is suspended or an ad owns the pause.
  const inactiveInput = event => {
    if (!savingFromLifecycle && (!foreground || doc.hidden || host?.getStatus() === 'PAUSED')) {
      event.preventDefault(); event.stopImmediatePropagation();
    }
  };
  for (const type of ['click','pointerdown','pointerup','keydown']) doc.addEventListener(type,inactiveInput,true);
  doc.addEventListener('visibilitychange', visibility);
  doc.addEventListener('contextmenu', event => event.preventDefault());
  doc.addEventListener('dragstart', event => event.preventDefault());
  const style = doc.createElement('style');
  style.textContent = 'html,body,#game {-webkit-touch-callout:none; -webkit-user-select:none; user-select:none;} input,textarea {-webkit-user-select:auto;user-select:auto;}';
  style.textContent += `
    body.original-game #game .ludory-narrative__journal { background:rgba(13,25,34,.97); border:1px solid rgba(183,200,210,.32); border-radius:12px; padding:16px; }
    body.original-game #game .rustore-travel-journal h3 { margin:0 0 5px; font-size:1.04em; font-weight:600; color:#f5eee4; }
    body.original-game #game .rustore-journal-intro { margin:0 0 14px; font-size:.8em; color:#b9c9d2; line-height:1.4; }
    body.original-game #game .rustore-journal-list { list-style:none; margin:0; padding:0; display:grid; gap:0; }
    body.original-game #game .rustore-journal-list li { margin:0; padding:12px 0; border-top:1px solid rgba(183,200,210,.22); }
    body.original-game #game .rustore-journal-list h4 { margin:0 0 4px; font-size:.93em; color:#e7d6b8; font-weight:600; }
    body.original-game #game .rustore-journal-list p,body.original-game #game .rustore-journal-empty { margin:0; font-size:.9em; line-height:1.47; color:#f5f1ef; }
  `;
  doc.head.append(style);
  const gateway = createAdGateway({ provider: adProvider, acquirePause: () => lifecycle?.acquirePause() ?? (() => {}) }); // NoAds baseline. An explicitly approved native provider is a separate build.
  return startNarrative({ platform: { async prepare(game) {
    const ns = gameKey + game.id + ':';
    const locales = ['ru','en'].filter(locale => Object.hasOwn(game.title,locale));
    if (!locales.length) throw new Error('RuStore narrative requires Russian or English localization');
    const preferred = (local.getItem(ns + 'locale') || windowObject.navigator.language || 'ru').split('-')[0];
    const locale = locales.includes(preferred) ? preferred : locales.includes('ru') ? 'ru' : locales[0];
    const storage = Object.freeze({
      async load(key) { const result = local.getItem(ns + key); return result === null ? null : JSON.parse(result); },
      async save(key, record) { local.setItem(ns + key, JSON.stringify(record)); },
      async clear(key) { local.removeItem(ns + key); },
    });
    languageObserver = new windowObject.MutationObserver(() => {
      const language = doc.documentElement.lang;
      if (locales.includes(language)) local.setItem(ns + 'locale', language);
    });
    languageObserver.observe(doc.documentElement, { attributes: true, attributeFilter: ['lang'] });
    return { storage, locale, supportedLocales: locales,
      attach(runtimeHost) { host = runtimeHost; lifecycle = wireLifecycle(host); },
      async ready() {},
      async dispose() {
        stopAds?.(); languageObserver?.disconnect(); privacyObserver?.disconnect(); adProvider?.dispose?.();
        doc.removeEventListener('visibilitychange', visibility);
        for (const type of ['click','pointerdown','pointerup','keydown']) doc.removeEventListener(type,inactiveInput,true);
      },
    };
  } } }).then(runtimeHost => {
    host = runtimeHost;
    sync();
    const install = authoredStory?.installNarrativeInterstitials;
    if(adProvider?.openPrivacy){
      const panel=doc.querySelector('[data-ui="settings-panel"]');
      if(panel){const button=doc.createElement('button');button.type='button';button.dataset.ui='ad-privacy';
        const about=doc.createElement('p');about.dataset.ui='ad-sdk-about';
        about.style.cssText='font-size:0.72rem;opacity:0.78;margin:0.6rem 0 0;line-height:1.35';
        const localize=()=>{const en=doc.documentElement.lang==='en';
          button.textContent=en?'Ads and privacy':'Реклама и конфиденциальность';
          about.textContent=en?'About: Made with Yandex Mobile Ads SDK':'О программе: Создано с использованием Yandex Mobile Ads SDK';};
        localize();button.addEventListener('click',()=>adProvider.openPrivacy(doc.documentElement.lang));panel.append(button,about);
        privacyObserver=new windowObject.MutationObserver(localize);privacyObserver.observe(doc.documentElement,{attributes:true,attributeFilter:['lang']});}
    }
    if (typeof install === 'function') {
      stopAds = install({ host, async showFullscreen() {
        // The authored hook only runs on real forward actions at approved episode/break boundaries.
        // NoAds never pauses, blocks, or shows a placeholder over the story.
        return gateway.show({ eligible: Boolean(!doc.hidden && foreground && !root?.inert && host.getStatus() === 'RUNNING') });
      } });
      status.dataset.interstitialStatus = adProvider?.openPrivacy?'production-ads-provider':adProvider?'demo-ads-provider':'no-ads-ready';
    } else {
      status.dataset.interstitialStatus = 'no-author-boundaries';
    }
    status.dataset.rustoreReady = 'true';
    return host;
  }).catch(error => {
    delete status.dataset.rustoreReady;
    status.dataset.errorCode = error.code ?? 'ERROR';
    status.textContent = error.message;
    throw error;
  });
}

// Explicitly enabled only by a separate .adsdemo Android build. Native sends a
// one-command MessagePort to the exact local HTTPS origin; no generic JS bridge.
function createNativeAdProvider(windowObject,production){
  let port=null, ready=false, serial=0, pending=null;
  function settle(shown) {
    if(!pending)return;
    const p=pending;pending=null;
    windowObject.clearTimeout(p.timer);p.resolve({shown});
  }
  function message(event) {
    const data=String(event.data);
    if(data==='ready:1')ready=true;
    else if(data==='ready:0')ready=false;
    else if(pending && data==='result:'+pending.id+':1')settle(true);
    else if(pending && data==='result:'+pending.id+':0')settle(false);
  }
  function connect(event) {
    if(event.data!==(production?'LUDORY_ADS_PRODUCTION_PORT_V1':'LUDORY_ADS_DEMO_PORT_V1') || event.ports?.length!==1)return;
    settle(false);port?.close();
    port=event.ports[0];ready=false;
    port.onmessage=message;port.start?.();
  }
  windowObject.addEventListener('message',connect);
  return Object.freeze({
    ...(production?{openPrivacy(locale){try{port?.postMessage(locale==='en'?'privacy:en':'privacy:ru')}catch{}}}:{}),
    canShow:()=>Boolean(port&&ready&&!pending),
    async show() {
      if(!port||!ready||pending)return {shown:false};
      ready=false;
      return new Promise(resolve=>{
        const id=String(++serial);
        // Covers a lost native channel. If a full-screen ad backgrounds the
        // Activity, the independent lifecycle lock still prevents gameplay.
        pending={id,resolve,timer:windowObject.setTimeout(()=>settle(false),120000)};
        try{port.postMessage('show:'+id)}catch{settle(false)}
      });
    },
    dispose(){windowObject.removeEventListener('message',connect);settle(false);port?.close();port=null;ready=false;}
  });
}
export function createNativeDemoAdProvider(windowObject=globalThis.window){return createNativeAdProvider(windowObject,false);}
export function createNativeProductionAdProvider(windowObject=globalThis.window){return createNativeAdProvider(windowObject,true);}
