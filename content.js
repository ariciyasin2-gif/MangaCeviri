(function() {
  "use strict";
  const DEFAULT_SETTINGS = {
    autoTranslate: true,
    showOriginal: false,
    fontScale: 1,
    matchTextStyle: true,
    matchTextColor: true,
    overlayFont: '',
    profile: "balanced",
    readingDirection: "ltr",
    translationMode:'opus',ollamaEnabled:false,ollamaEndpoint:'http://127.0.0.1:11434',allowOpusFallback:false,claudeModel:'claude-haiku-5-5',glossary:{},
    debugMock: false
  };
  const KEY = "mangaflow.settings";
  const ENABLED_KEY = "mangaflow.enabled";
  function sanitizeSettings(raw) {
    const s = { ...DEFAULT_SETTINGS, ...raw ?? {} };
    s.fontScale = Math.min(1.6, Math.max(0.6, Number(s.fontScale) || 1));
    s.matchTextStyle = s.matchTextStyle !== false;
    s.matchTextColor = s.matchTextColor !== false;
    const family = typeof s.overlayFont === 'string' && !/[\x00-\x1f\x7f]/.test(s.overlayFont) ? s.overlayFont.trim() : '';
    s.overlayFont = family.length <= 80 ? family : '';
    if (s.profile !== "fast" && s.profile !== "balanced") s.profile = "balanced";
    s.autoTranslate = !!s.autoTranslate;
    s.showOriginal = !!s.showOriginal;
    s.debugMock = !!s.debugMock;
    delete s.ocrEngine;delete s.storyContext;
    return {...s,...globalThis.MangaFlowTranslation.options(s),...globalThis.MangaFlowTranslation.memoryOptions(s)};
  }
  async function loadSettings() {
    const r = await chrome.storage.local.get(KEY);
    return sanitizeSettings(r[KEY]);
  }
  // OCR ve çeviri motor tarafında ayrı şeritlerde çalışır; 2 görev, bir görselin OCR'ını öncekinin çevirisiyle örtüştürür.
  function concurrencyFor(profile) {
    return profile === "fast" ? 3 : 2;
  }
  class PermanentError extends Error {
    constructor(message) {
      super(message);
      this.name = "PermanentError";
    }
  }
  class TaskQueue {
    constructor(concurrency = 1, onError = () => {
    }) {
      this.concurrency = concurrency;
      this.onError = onError;
    }
    tasks = /* @__PURE__ */ new Map();
    running = 0;
    seq = 0;
    get pendingCount() {
      let n = 0;
      for (const t of this.tasks.values()) if (!t.started) n++;
      return n;
    }
    get runningCount() {
      return this.running;
    }
    has(key) {
      return this.tasks.has(key);
    }
    setConcurrency(n) {
      this.concurrency = Math.max(1, Math.floor(n));
      this.pump();
    }
    /** Aynı anahtar zaten kuyrukta/çalışıyorsa yeni görev oluşturmaz; yalnızca önceliği yükseltir. */
    enqueue(key, priority, fn) {
      const existing = this.tasks.get(key);
      if (!existing && this.tasks.size >= 8) return Promise.resolve("full");
      if (existing) {
        if (!existing.started && priority < existing.priority) existing.priority = priority;
        return existing.promise;
      }
      let resolve;
      const promise = new Promise((r) => resolve = r);
      const task = {
        key,
        priority,
        seq: this.seq++,
        fn,
        controller: new AbortController(),
        started: false,
        promise,
        resolve
      };
      this.tasks.set(key, task);
      this.pump();
      return promise;
    }
    reprioritize(key, priority) {
      const t = this.tasks.get(key);
      if (t && !t.started) t.priority = priority;
    }
    /** Bekleyen görevi kaldırır; çalışan görevin sinyalini iptal eder. */
    cancel(key) {
      const t = this.tasks.get(key);
      if (!t) return false;
      t.controller.abort();
      if (!t.started) {
        this.tasks.delete(key);
        t.resolve("cancelled");
      }
      return true;
    }
    /** Yalnızca henüz başlamamış görevleri iptal eder (çalışanlara dokunmaz) veya hepsini. */
    cancelAll(opts = {}) {
      for (const t of [...this.tasks.values()]) {
        if (!t.started || opts.includeRunning) this.cancel(t.key);
      }
    }
    pump() {
      while (this.running < this.concurrency) {
        let best;
        for (const t of this.tasks.values()) {
          if (t.started) continue;
          if (!best || t.priority < best.priority || t.priority === best.priority && t.seq < best.seq) best = t;
        }
        if (!best) return;
        this.start(best);
      }
    }
    start(t) {
      t.started = true;
      this.running++;
      let result = "done";
      Promise.resolve().then(() => t.fn(t.controller.signal)).catch((err) => {
        if (t.controller.signal.aborted) result = "cancelled";
        else {
          result = "error";
          try {
            this.onError(t.key, err);
          } catch {
          }
        }
      }).finally(() => {
        if (t.controller.signal.aborted && result === "done") result = "cancelled";
        this.running--;
        if (this.tasks.get(t.key) === t) this.tasks.delete(t.key);
        t.resolve(result);
        this.pump();
      });
    }
  }
  const DEFAULT_LIMITS = {
    ocr: { maxEntries: 3e3, maxBytes: 30 * 1024 * 1024 },
    tr: { maxEntries: 2e4, maxBytes: 20 * 1024 * 1024 }
  };
  function req(r) {
    return new Promise((res, rej) => {
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  function done(tx) {
    return new Promise((res, rej) => {
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error ?? new Error("IndexedDB işlemi iptal edildi"));
    });
  }
  class Cache {
    constructor(name = "mangaflow", idb = indexedDB, limits = DEFAULT_LIMITS) {
      this.name = name;
      this.idb = idb;
      this.limits = limits;
    }
    dbp;
    putsSincePrune = {ocr: 0, tr: 0};
    db() {
      if (!this.dbp) {
        this.dbp = new Promise((res, rej) => {
          const open = this.idb.open(this.name, 1);
          open.onupgradeneeded = () => {
            const db = open.result;
            for (const s of ["ocr", "tr"]) {
              const store = db.createObjectStore(s, { keyPath: "key" });
              store.createIndex("lastUsed", "lastUsed");
            }
          };
          open.onsuccess = () => res(open.result);
          open.onerror = () => rej(open.error);
        });
        this.dbp.catch(() => this.dbp = void 0);
      }
      return this.dbp;
    }
    async get(store, key, version) {
      const db = await this.db();
      const tx = db.transaction(store, "readwrite");
      const s = tx.objectStore(store);
      const rec = await req(s.get(key));
      if (!rec) return void 0;
      if (rec.version !== version) {
        s.delete(key);
        await done(tx);
        return void 0;
      }
      const now = Date.now();
      if (now - rec.lastUsed >= 60000 || now < rec.lastUsed) {
        rec.lastUsed = now;
        s.put(rec);
      }
      await done(tx);
      return rec.value;
    }
    async put(store, key, value, version) {
      const db = await this.db();
      const tx = db.transaction(store, "readwrite");
      const rec = { key, value, version, size: JSON.stringify(value).length + key.length, lastUsed: Date.now() };
      tx.objectStore(store).put(rec);
      await done(tx);
      if (++this.putsSincePrune[store] >= 50) {
        this.putsSincePrune[store] = 0;
        await this.prune(store).catch(() => {
        });
      }
    }
    /** En az kullanılan kayıtları, limitler içine girene kadar siler. */
    async prune(store, limits = this.limits[store]) {
      const db = await this.db();
      const tx = db.transaction(store, "readwrite");
      const s = tx.objectStore(store);
      const all = await req(s.index("lastUsed").getAll());
      let count = all.length;
      let bytes = all.reduce((n, r) => n + r.size, 0);
      let removed = 0;
      for (const r of all) {
        if (count <= limits.maxEntries && bytes <= limits.maxBytes) break;
        s.delete(r.key);
        count--;
        bytes -= r.size;
        removed++;
      }
      await done(tx);
      return removed;
    }
    async clear() {
      const db = await this.db();
      const tx = db.transaction(["ocr", "tr"], "readwrite");
      tx.objectStore("ocr").clear();
      tx.objectStore("tr").clear();
      await done(tx);
    }
    async stats() {
      const db = await this.db();
      const tx = db.transaction(["ocr", "tr"], "readonly");
      const out = {};
      for (const s of ["ocr", "tr"]) {
        const all = await req(tx.objectStore(s).getAll());
        out[s] = { entries: all.length, bytes: all.reduce((n, r) => n + r.size, 0) };
      }
      return out;
    }
    async close() {
      if (!this.dbp) return;
      (await this.dbp).close();
      this.dbp = void 0;
    }
  }
  // Motor kuyruğu dolu (busy) geçicidir (ör. birden çok sekme): kalıcı hata sayılmaz, yeniden denenir.
  async function engine(op,payload,signal){const requestId=crypto.randomUUID();const cancel=()=>{void chrome.runtime.sendMessage({type:'engine',op:'cancel',requestId}).catch(()=>{});};signal?.addEventListener('abort',cancel,{once:true});try{if(signal)abortIfNeeded(signal);const r=await chrome.runtime.sendMessage({type:'engine',op,requestId,...payload});if(signal)abortIfNeeded(signal);if(!r?.ok)throw r?.busy?new Error(r.error):new PermanentError(r?.error||'Motor yanıt vermedi');return r.result;}finally{signal?.removeEventListener('abort',cancel);}}
  // OCR önbelleği sürüm taşır; model değişince eski sonuçlar kullanılmaz.
  class RealOcr {
    id = 'PP-OCR (PaddleOCR) / İngilizce';
    version = 'ppocr-v6tdet-en5rec-v2';
    recognize(data, signal) {
      return engine('ocr', {data}, signal);
    }
  }
  const Contract=globalThis.MangaFlowTranslation;
  // Offscreen motoru 'chrome' modunu tanımaz: Chrome yerleşik çeviri kullanılamadığında OPUS-MT seçeneğiyle çağrılır.
  function engineOptions(settings){return ['chrome','claude','hybrid'].includes(settings.translationMode)?{...settings,translationMode:'opus'}:settings;}
  class RealTranslator {constructor(settings,chromeApi=globalThis.MangaFlowChrome){this.settings=settings;this.id={hybrid:'Hibrit · OPUS-MT + TranslateGemma',opus:'OPUS-MT (önerilen)',chrome:'Chrome çevirisi (alternatif)',claude:'Claude API',ollama:'TranslateGemma 4B (deneysel)'}[settings.translationMode];this.version='router-v4';
      if (settings.translationMode==='hybrid') {
        const rpc=async(operation,payload,signal)=>{
          abortIfNeeded(signal);
          const requestId=crypto.randomUUID();
          const cancel=()=>void chrome.runtime.sendMessage({type:'hybridCancel',requestId}).catch(()=>{});
          signal.addEventListener('abort',cancel,{once:true});
          try {
            const {ollamaEndpoint,ollamaModel}=settings;
            const r=await chrome.runtime.sendMessage({type:'hybridRpc',operation,requestId,options:{ollamaEndpoint,ollamaModel},...payload});
            abortIfNeeded(signal);
            if(!r?.ok)throw Error(r?.error||'Yerel TranslateGemma yanıt vermedi.');
            return r.result;
          } finally {signal.removeEventListener('abort',cancel);}
        };
        this.hybrid=new globalThis.MangaFlowHybrid.HybridTranslator({
          opus:(request,signal)=>engine('translate',{request,options:engineOptions(settings),expected:Contract.OPUS},signal),
          describeGemma:(_,signal)=>rpc('describe',{},signal),
          refine:(request,expected,context,signal)=>engine('hybridReview',{request,expected,context,options:{
            ollamaEndpoint:settings.ollamaEndpoint,ollamaModel:settings.ollamaModel}},signal)
        });
      }
      this.chromeApi=chromeApi;this.local=settings.translationMode==='chrome'&&chromeApi?new chromeApi.ChromeBuiltinTranslator(globalThis):null;}
    /** Chrome çevirisinin nerede kullanılabildiği: önce içerik betiği (mesaj gidiş-dönüşü yok), sonra eklenti kökenindeki offscreen belgesi. */
    async chromeStatus(signal){if(this.settings.translationMode!=='chrome')return {state:'off'};if(!this.local)return {state:'unsupported'};
      // "Hazır" yanıtı saklanır (her görselde yeniden sorulmaz); çeviri hata verirse sıfırlanır.
      if(this.ready)return this.ready;const status=await this.findChrome(signal);if(status.state==='available')this.ready=status;return status;}
    async findChrome(signal){const state=await this.local.availability();if(signal)abortIfNeeded(signal);if(state==='available')return {state,where:'local'};
      const remote=await chrome.runtime.sendMessage({type:'chromeTranslator',op:'availability'}).catch(()=>null);
      if(remote?.ok&&remote.result==='available')return {state:'available',where:'offscreen'};
      return {state:state==='unsupported'&&remote?.ok?remote.result:state};}
    // OPUS-MT'nin kimliği sabittir: motora sorulursa yanıt, çeviri sırasındaki işlerin (ve model yüklemesinin) arkasında bekler.
    async identify(options,signal){return options.translationMode==='opus'?{engine:Contract.OPUS,warnings:[]}:engine('describe',{options},signal);}
    async describe(signal){const options=engineOptions(this.settings);
      if(this.hybrid)return this.hybrid.describe(this.settings,signal);
      if(this.settings.translationMode==='claude'){const r=await chrome.runtime.sendMessage({type:'claudeStatus'}).catch(e=>({ok:false,error:e.message}));if(signal)abortIfNeeded(signal);
        if(r?.ok&&r.result.ready)return {engine:r.result.engine,warnings:[]};const reason=r?.result?.reason||r?.error||'Claude bağlantısı hazır değil.';if(!this.settings.allowOpusFallback)throw Error(reason);const d=await this.identify(options,signal);return {...d,warnings:[reason+' İzninizle OPUS-MT kullanıldı.',...(d.warnings||[])]};}
      if(this.settings.translationMode!=='chrome')return this.identify(options,signal);
      const status=await this.chromeStatus(signal);if(signal)abortIfNeeded(signal);this.where=status.where;
      if(status.state==='available')return {engine:this.chromeApi.engineInfo(),warnings:[]};
      const d=await this.identify(options,signal);return {...d,warnings:[this.chromeApi?.fallbackMessage(status.state)||'Chrome yerleşik çeviri bu tarayıcıda yok; OPUS-MT kullanıldı.',...(d.warnings||[])]};}
    async translate(request,signal,expected,extra){const options=engineOptions(this.settings);
      if(this.hybrid)return this.hybrid.translate(request,this.settings,expected,signal,extra?.draft);
      if(expected?.id==='claude')return this.translateClaude(request,signal,expected,extra,options);
      if(expected?.id!=='chrome')return engine('translate',{request,options,expected},signal);
      try{if(this.where==='offscreen'){const r=await chrome.runtime.sendMessage({type:'chromeTranslator',op:'translate',request});if(signal)abortIfNeeded(signal);if(!r?.ok)throw Error(r?.error||'Chrome çevirisi yanıt vermedi');return r.result;}
        return await this.local.translate(request,signal);}
      catch(e){if(signal?.aborted)throw e;this.ready=null;const r=await engine('translate',{request,options},signal);return {...r,warnings:[...(r.warnings||[]),'Chrome yerleşik çeviri bu görselde başarısız oldu; OPUS-MT kullanıldı. '+(e.message||e)]};}}
    /** Claude API: metin ve balon kırpıntıları servis çalışanına gider (anahtar orada); hata olursa görsel OPUS-MT ile çevrilir. */
    async translateClaude(request,signal,expected,extra,options){const requestId=crypto.randomUUID(),cancel=()=>chrome.runtime.sendMessage({type:'claudeCancel',requestId}).catch(()=>{});signal?.addEventListener('abort',cancel,{once:true});
      try{const r=await chrome.runtime.sendMessage({type:'claudeTranslate',request,crops:extra?.crops||{},expected,requestId});if(signal)abortIfNeeded(signal);if(!r?.ok)throw Error(r?.error||'Claude yanıt vermedi');return r.result;}
      catch(e){if(signal?.aborted||!this.settings.allowOpusFallback)throw e;const r=await engine('translate',{request:{balloons:request.balloons,glossary:request.glossary},options},signal);return {...r,warnings:[...(r.warnings||[]),'Claude çevirisi bu görselde başarısız oldu; izninizle OPUS-MT kullanıldı. '+(e.message||e)]};}
      finally{signal?.removeEventListener('abort',cancel);}}
    /** Chrome çevirisi hazırsa 500 MB'lık OPUS modeli önceden yüklenmez. */
    async warmup(signal){if(this.settings.translationMode==='claude'){const r=await chrome.runtime.sendMessage({type:'claudeStatus'}).catch(()=>null);if(r?.ok&&r.result.ready)return 'claude';if(!this.settings.allowOpusFallback)throw Error(r?.result?.reason||r?.error||'Claude bağlantısı hazır değil.');}const status=await this.chromeStatus(signal);if(signal)abortIfNeeded(signal);if(status.state==='available'){try{if(status.where==='local')await this.local.create();return 'chrome';}catch{}}
      await engine('warmup',{options:engineOptions(this.settings)},signal);return 'opus';}}
  /** TranslateGemma beklenirken gösterilen hızlı çeviri: yalnızca Chrome yerleşik çeviri. OPUS'a dönülmez (Gemma ile birlikte belleğe sığmaz). */
  class PreviewTranslator extends RealTranslator {
    constructor(settings){super({...settings,translationMode:'chrome'});}
    async describe(signal){const status=await this.chromeStatus(signal);if(signal)abortIfNeeded(signal);this.where=status.where;
      if(status.state!=='available')throw new PermanentError('Hızlı ön çeviri kullanılamıyor: Chrome çevirisi hazır değil. “Chrome çevirisini hazırla” düğmesine tıklayın.');
      return {engine:this.chromeApi.engineInfo(),warnings:[]};}
    async translate(request,signal){if(this.where!=='offscreen')return this.local.translate(request,signal);
      const r=await chrome.runtime.sendMessage({type:'chromeTranslator',op:'translate',request});if(signal)abortIfNeeded(signal);if(!r?.ok)throw Error(r?.error||'Chrome çevirisi yanıt vermedi');return r.result;}
  }
  class ImageWatcher {
    constructor(opts) {
      this.opts = opts;
      this.minW = opts.minWidth ?? 300;
      this.minH = opts.minHeight ?? 300;
    }
    states = /* @__PURE__ */ new Map();
    loading = new Map();
    ioVisible;
    ioNear;
    mo;
    pruneTimer;
    minW;
    minH;
    start() {
      if (this.ioVisible) return;
      this.ioVisible = new IntersectionObserver((es) => this.onIo(es, "visible"), { rootMargin: "0px" });
      // Webtoon önden yükleme: aşağıda 5 ekran boyu. Üst sınır bilinçli olarak 1 ekran: geçilen görselin işini sürdürmek
      // (200% denendi) sıradaki görünür görseli geciktirdi; kısmi çeviri ve OCR önbelleği iptalde korunur.
      this.ioNear = new IntersectionObserver((es) => this.onIo(es, "near"), { rootMargin: "100% 0px 500% 0px" });
      this.mo = new MutationObserver((muts) => {
        for (const m of muts) {
          if (m.type === "attributes") {
            const t = m.target;
            if (t instanceof HTMLImageElement) this.reset(t);
          } else {
            m.addedNodes.forEach((n) => this.scanNode(n));
            m.removedNodes.forEach((n) => this.forgetNode(n));
          }
        }
      });
      this.mo.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["src", "srcset", "data-src"]
      });
      document.querySelectorAll("img").forEach((i) => this.consider(i));
      this.pruneTimer = window.setInterval(() => this.prune(), 3e4);
    }
    stop() {
      this.ioVisible?.disconnect();
      this.ioNear?.disconnect();
      this.mo?.disconnect();
      this.ioVisible = this.ioNear = void 0;
      this.mo = void 0;
      if (this.pruneTimer) clearInterval(this.pruneTimer);
      for (const img of this.loading.keys()) this.stopWaiting(img);
      for (const img of this.states.keys()) this.drop(img);
    }
    /** İzlenen görseller ve güncel öncelikleri. */
    tracked() {
      return [...this.states].map(([img, s]) => ({ img, priority: s.prio }));
    }
    get size() {
      return this.states.size;
    }
    isCandidate(img) {
      if (this.opts.ignore?.(img)) return false;
      return img.complete && img.naturalWidth >= this.minW && img.naturalHeight >= this.minH;
    }
    stopWaiting(img) {
      const listener = this.loading.get(img);
      if (!listener) return;
      img.removeEventListener("load", listener);
      img.removeEventListener("error", listener);
      this.loading.delete(img);
    }
    consider(img) {
      if (!this.ioVisible || !img.isConnected || this.states.has(img)) return;
      if (!this.isCandidate(img)) {
        if (!img.complete && !this.loading.has(img) && !this.opts.ignore?.(img)) {
          const listener = event => {
            this.stopWaiting(img);
            if (event.type === "load") this.consider(img);
          };
          this.loading.set(img, listener);
          img.addEventListener("load", listener);
          img.addEventListener("error", listener);
        }
        return;
      }
      // Bazı okuyucular (webtoons) geri kaydırmada src'yi aynı değerle yeniden atar ve 'load' tekrar tetiklenir: adres değişmediyse görsel aynıdır, kutular silinmez.
      const onLoad=()=>{const st=this.states.get(img);if(st&&st.src===(img.currentSrc||img.src))return;this.drop(img);this.consider(img);};img.addEventListener('load',onLoad);
      this.stopWaiting(img);
      const src = img.currentSrc || img.src;
      this.states.set(img, { onLoad, visible: false, near: false, prio: null, src,
        key: imageKey(src, img.naturalWidth, img.naturalHeight) });
      this.opts.onTrack?.(this.states.get(img));
      this.ioVisible?.observe(img);
      this.ioNear?.observe(img);
    }
    reset(img) {
      const s = this.states.get(img);
      if (s && s.src === (img.currentSrc || img.src)) return;
      this.drop(img);
      this.consider(img);
    }
    drop(img) {
      this.stopWaiting(img);
      const state=this.states.get(img);if(!state)return;img.removeEventListener("load",state.onLoad);this.states.delete(img);
      this.ioVisible?.unobserve(img);
      this.ioNear?.unobserve(img);
      this.opts.onRemove(img, state.key);
    }
    scanNode(n) {
      if (n instanceof HTMLImageElement) this.consider(n);
      else if (n instanceof Element) n.querySelectorAll("img").forEach((i) => this.consider(i));
    }
    forgetNode(n) {
      if (n instanceof HTMLImageElement) {
        if (!n.isConnected) this.drop(n);
      } else if (n instanceof Element) {
        n.querySelectorAll("img").forEach((i) => {
          if (!i.isConnected) this.drop(i);
        });
      }
    }
    prune() {
      for (const img of [...this.states.keys()]) if (!img.isConnected) this.drop(img);
      for (const img of this.loading.keys()) if (!img.isConnected) this.stopWaiting(img);
    }
    onIo(entries, kind) {
      for (const e of entries) {
        const img = e.target;
        const s = this.states.get(img);
        if (!s) continue;
        s[kind] = e.isIntersecting;
        const prio = s.visible ? 0 : s.near ? 1 : null;
        if (prio !== s.prio) {
          s.prio = prio;
          this.opts.onChange(img, prio);
        }
      }
    }
  }
  const {OverlayRenderer,HOST_ID}=globalThis.MangaFlowOverlay;
  function normalizeText(t) {
    return t.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();
  }
  function unionBox(a, b) {
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
  }
  function iou(a, b) {
    const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
    const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    const inter = ix * iy;
    const uni = a.w * a.h + b.w * b.h - inter;
    return uni > 0 ? inter / uni : 0;
  }
  function verticalOverlap(a, b) {
    return Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  }
  function horizontalOverlap(a, b) {
    return Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  }
  class UnionFind {
    p;
    constructor(n) {
      this.p = Array.from({ length: n }, (_, i) => i);
    }
    find(i) {
      let r = i;
      while (this.p[r] !== r) r = this.p[r];
      while (this.p[i] !== r) {
        const next = this.p[i];
        this.p[i] = r;
        i = next;
      }
      return r;
    }
    union(a, b) {
      const ra = this.find(a);
      const rb = this.find(b);
      if (ra !== rb) this.p[ra] = rb;
    }
  }
  /** Çizimden gelen "|/=~" gibi gürültü satırlarını eler; harf oranı düşük satır metin değildir. */
  function looksLikeText(t) {
    const chars = t.replace(/\s/g, "").replace(/[.,!?'"…\-]/g, "");
    const letters = (t.match(/\p{L}/gu) ?? []).length;
    return letters > 0 && letters / Math.max(1, chars.length) >= 0.6;
  }
  /** Balon satırlarını birleştirir; satır sonunda tireyle bölünen kelimeyi ("SOME-" + "THING") geri birleştirir. */
  function joinLines(lines) {
    let out = "";
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (/\p{L}-$/u.test(out) && /^\p{L}/u.test(line) && !/(^|\s)\p{L}-$/u.test(out)) out = out.slice(0, -1) + line;
      else out = out ? out + " " + line : line;
    }
    return out.replace(/\s+/g, " ").trim();
  }
  function groupLines(lines, opts = {}) {
    const { minConfidence = 45, minLineConfidence = 30, minLetters = 2, gapFactor = 0.9, overlapRatio = 0.25, singleLineConfidence = 70 } = opts;
    const ls = lines.filter((l) => l.text.trim().length > 0 && l.confidence >= minLineConfidence && l.box.w > 0 && l.box.h > 0 && looksLikeText(l.text));
    // Dikey komşuları tararken eşit koordinatlı balonların özgün sırasını koru.
    const byY = ls.map((_, index) => index).sort((a, b) => ls[a].box.y - ls[b].box.y);
    const uf = new UnionFind(ls.length);
    for (let first = 0; first < byY.length; first++) {
      const i = byY[first], a = ls[i].box;
      for (let second = first + 1; second < byY.length; second++) {
        const j = byY[second];
        const b = ls[j].box;
        if (b.y > a.y + a.h * (1 + gapFactor)) break;
        const ho = horizontalOverlap(a, b);
        if (ho / Math.min(a.w, b.w) < overlapRatio) continue;
        // Balonun yanındaki büyük SFX ("WHOOSH") satır yüksekliğiyle ayrılır: aynı balonun satırları benzer boydadır.
        if (Math.max(a.h, b.h) > 2.5 * Math.min(a.h, b.h)) continue;
        const gap = Math.max(0, Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h));
        if (gap <= gapFactor * Math.min(a.h, b.h) && Math.abs((a.x+a.w/2)-(b.x+b.w/2)) < Math.max(a.w,b.w)*0.35 && Math.abs(a.y-b.y)>Math.min(a.h,b.h)*0.4) uf.union(i, j);
      }
    }
    const clusters = /* @__PURE__ */ new Map();
    ls.forEach((l, i) => {
      const r = uf.find(i);
      const arr = clusters.get(r);
      if (arr) arr.push(l);
      else clusters.set(r, [l]);
    });
    const out = [];
    for (const group of clusters.values()) {
      group.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
      let box = group[0].box;
      let chars = 0;
      let weighted = 0;
      for (const l of group) {
        box = unionBox(box, l.box);
        const n = Math.max(1, l.text.trim().length);
        chars += n;
        weighted += l.confidence * n;
      }
      const text = joinLines(group.map((l) => l.text));
      const confidence = weighted / chars;
      const letters = (text.match(/\p{L}/gu) ?? []).length;
      if (confidence < minConfidence || letters < minLetters) continue;
      // Çizim çizgileri tek satırlık, düşük güvenli "ES", "NNN", "CaN A |" gibi sahte balonlar üretir.
      const words = (text.match(/\p{L}{3,}/gu) ?? []).length;
      if (group.length === 1 && confidence < singleLineConfidence && words < 2) continue;
      out.push({ box, text, confidence, lineCount: group.length, lines: group });
    }
    return sortReadingOrder(out, opts.rtl);
  }
  function sortReadingOrder(items, rtl = false) {
    const byY = [...items].sort((a, b) => a.box.y - b.box.y);
    const rows = [];
    let rowTop = -Infinity;
    let rowH = 0;
    for (const it of byY) {
      if (rows.length && it.box.y < rowTop + 0.5 * rowH) {
        rows[rows.length - 1].push(it);
      } else {
        rows.push([it]);
        rowTop = it.box.y;
        rowH = it.box.h;
      }
    }
    return rows.flatMap((r) => r.sort((a, b) => rtl ? b.box.x - a.box.x : a.box.x - b.box.x));
  }
  function dedupeBubbles(items) {
    const kept = [];
    const normalized = [];
    for (const it of items) {
      const n = normalizeText(it.text);
      let merged = false;
      for (let k = 0; k < kept.length; k++) {
        const other = kept[k];
        const a = it.box, b = other.box;
        if (a.y >= b.y + b.h || b.y >= a.y + a.h || a.x >= b.x + b.w || b.x >= a.x + a.w) continue;
        const on = normalized[k];
        const o = iou(it.box, other.box);
        const same = n === on && verticalOverlap(it.box, other.box) > 0 && horizontalOverlap(it.box, other.box) > 0;
        const contained = o > 0.2 && n.length > 0 && on.length > 0 && (n.includes(on) || on.includes(n));
        if (o > 0.5 || same || contained) {
          if (n.length > on.length) {
            kept[k] = it;
            normalized[k] = n;
          }
          merged = true;
          break;
        }
      }
      if (!merged) {
        kept.push(it);
        normalized.push(n);
      }
    }
    return kept;
  }
  function normalizeBox(b, imgW, imgH) {
    return { x: b.x / imgW, y: b.y / imgH, w: b.w / imgW, h: b.h / imgH };
  }
  function hash53(str, seed = 0) {
    let h1 = 3735928559 ^ seed;
    let h2 = 1103547991 ^ seed;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ h1 >>> 16, 2246822507) ^ Math.imul(h2 ^ h2 >>> 13, 3266489909);
    h2 = Math.imul(h2 ^ h2 >>> 16, 2246822507) ^ Math.imul(h1 ^ h1 >>> 13, 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
  }
  function imageKey(url, naturalWidth, naturalHeight) {
    const clean = url.split("#")[0] ?? url;
    return `${hash53(clean)}-${naturalWidth}x${naturalHeight}`;
  }
  function abortIfNeeded(signal) {
    if (signal.aborted) throw new DOMException("İptal edildi", "AbortError");
  }
  async function dataBlob(data){try{return await (await fetch(data)).blob();}catch{
      const m=/^data:([^;,]*)(;base64)?,(.*)$/s.exec(data||'');if(!m)throw Error('Görsel verisi okunamadı');
      return new Blob([m[2]?Uint8Array.from(atob(m[3]),c=>c.charCodeAt(0)):new TextEncoder().encode(decodeURIComponent(m[3]))],{type:m[1]||'image/png'});}}
  /** Claude için her balon grubunun kırpıntısı (JPEG, uzun kenar ≤ 800 px): süslü yazıda OCR hatalarını görerek düzeltir. */
  async function balloonCrops(data,bubbles,groups){if(typeof createImageBitmap!=='function'||typeof OffscreenCanvas!=='function')return {};
    const bmp=await createImageBitmap(await dataBlob(data)),W=bmp.width,H=bmp.height,out={};
    try{for(const g of groups){let x0=1,y0=1,x1=0,y1=0;for(const i of g){const b=bubbles[i].box;x0=Math.min(x0,b.x);y0=Math.min(y0,b.y);x1=Math.max(x1,b.x+b.w);y1=Math.max(y1,b.y+b.h);}
        const pad=Math.max(12,0.25*Math.min((x1-x0)*W,(y1-y0)*H)),sx=Math.max(0,x0*W-pad),sy=Math.max(0,y0*H-pad),sw=Math.min(W,x1*W+pad)-sx,sh=Math.min(H,y1*H+pad)-sy;if(sw<8||sh<8)continue;
        const k=Math.min(1,800/Math.max(sw,sh)),c=new OffscreenCanvas(Math.max(1,Math.round(sw*k)),Math.max(1,Math.round(sh*k))),g2=c.getContext('2d');g2.fillStyle='#fff';g2.fillRect(0,0,c.width,c.height);g2.drawImage(bmp,sx,sy,sw,sh,0,0,c.width,c.height);
        const bytes=new Uint8Array(await (await c.convertToBlob({type:'image/jpeg',quality:0.85})).arrayBuffer());let s='';for(let i=0;i<bytes.length;i+=32768)s+=String.fromCharCode(...bytes.subarray(i,i+32768));out[bubbles[g[0]].id]=btoa(s);}}
    finally{bmp.close?.();}return out;}
  /** Yerel, sınırlı boyutta piksel örnekleri. Balon zemini ve OCR satırlarının yazısı ayrı ölçülür. */
  async function sampleBalloonAppearance(data, bubbles, signal) {
    const appearance = globalThis.MangaFlowOverlay;
    if (!appearance || typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function' || !bubbles.length) return bubbles;
    const fonts = globalThis.MangaFlowFonts;
    const matcher = globalThis.MangaFlowFontMatcher;
    const candidates = matcher && fonts && bubbles.some(b => b.appearanceLines?.length) ? await fonts.candidates() : [];
    abortIfNeeded(signal);
    const bmp = await createImageBitmap(await dataBlob(data));
    try {
      const canvas = new OffscreenCanvas(384, 256);
      const ctx = canvas.getContext('2d', {willReadFrequently: true});
      if (!ctx) return bubbles;
      const crop = (box, padX, padY, maxWidth, maxHeight) => {
        const x = Math.max(0, Math.floor((box.x - padX * box.w) * bmp.width));
        const y = Math.max(0, Math.floor((box.y - padY * box.h) * bmp.height));
        const w = Math.min(bmp.width, Math.ceil((box.x + (1 + padX) * box.w) * bmp.width)) - x;
        const h = Math.min(bmp.height, Math.ceil((box.y + (1 + padY) * box.h) * bmp.height)) - y;
        if (w < 1 || h < 1) return null;
        const scale = Math.min(1, maxWidth / w, maxHeight / h);
        const dw = Math.max(1, Math.round(w * scale)), dh = Math.max(1, Math.round(h * scale));
        ctx.clearRect(0, 0, dw, dh);
        ctx.drawImage(bmp, x, y, w, h, 0, 0, dw, dh);
        return ctx.getImageData(0, 0, dw, dh);
      };
      const styled = [];
      for (const [i, {appearanceLines, ...balloon}] of bubbles.entries()) {
        if (i % (candidates.length ? 6 : 12) === 0) {
          // Uzun webtoon görselinde sekme, iptal mesajlarını arada işleyebilir.
          if (i) await new Promise(resolve => setTimeout(resolve, 0));
          abortIfNeeded(signal);
        }
        const pixels = crop(balloon.box, 0.06, 0.12, 128, 96);
        const colors = pixels && appearance.balloonColors(pixels.data);
        const lines = (appearanceLines || []).map(({box, text}) => ({imageData: crop(box, 0.04, 0.16, 384, 64), text}))
          .filter(line => line.imageData);
        const samples = lines.map(line => line.imageData);
        const textStyle = appearance.estimateTextStyle?.(samples);
        const inkColors = appearance.estimateInkColors?.(samples, colors?.bg);
        const match = candidates.length >= 2 && matcher.match(lines.map(line => ({...line, inkColors})), candidates);
        const mangaFont = match ? candidates.find(font => font.family === match)?.name : undefined;
        styled.push({...balloon, bg: colors?.bg, fg: colors?.fg, textStyle, inkColors, mangaFont});
      }
      return styled;
    } finally {
      bmp.close();
    }
  }
  /** İlk parça küçük tutulur ki okuyucu ilk balonu hemen görsün; sonrakiler bağlamı korumak için sırayla çevrilir. */
  const CHUNK_PLAN=[2,4];
  /** OPUS/Chrome: görünen görselde ilk 2 balon hemen, kalanı birlikte; henüz görünmeyende ara gösterim gerekmez, toplu çeviri daha hızlıdır. */
  const planFor=(engineId,visible)=>engineId==='hybrid'?[256]:engineId==='ollama'?CHUNK_PLAN:visible?[2,6]:[6];
  function chunkRanges(n,plan=CHUNK_PLAN){const out=[];let i=0,k=0;while(i<n){const size=plan[Math.min(k++,plan.length-1)];out.push([i,Math.min(n,i+size)]);i+=size;}return out;}
  /** Balonları küçük, sıralı parçalarla çevirir. Her parça kendi istek kimliğiyle önbelleğe alınır (iptal sonrası tekrar iş yapılmaz);
   *  tam yanıt yalnızca bütün parçalar bitince döner. Hibrit yalnızca önceki tek İngilizce repliği kullanabilir. */
  async function translateProgressively({request,bubbles,translator,cache,expected,signal,onPartial,plan,expand=t=>t,extra}){
    const ranges=chunkRanges(request.balloons.length,plan),translations=new Array(request.balloons.length).fill(null);
    const warnings=[],engines=[];let metrics=null,cacheable=true;
    for(const [a,b] of ranges){abortIfNeeded(signal);
      const hybrid=expected.id==='hybrid';
      const part=ranges.length===1?request:Contract.normalizeRequest({balloons:request.balloons.slice(a,b),glossary:request.glossary});
      let r=ranges.length===1?null:await cache.get('tr',await Contract.storageIdentity(expected,part),expected.version);
      const draft=values=>{
        abortIfNeeded(signal);
        const tmp=translations.slice();
        tmp.splice(a,values.length,...values);
        const shown=expand(tmp);
        onPartial?.(bubbles.map((x,i)=>({...x,tr:shown[i],engine:'opus'})));
      };
      if(!r){r=await translator.translate(part,signal,expected,hybrid?{draft}:extra);abortIfNeeded(signal);r={...r,translations:Contract.settle(r.translations,part)};
        // Çevrilemeyen balon (null) içeren yanıt önbelleğe girmez; sayfa yenilenince yeniden denenir.
        if(r.skipCache)cacheable=false;
        if(!r.skipCache&&ranges.length>1&&!r.translations.includes(null))await cache.put('tr',await Contract.storageIdentity(r.engine,part),r,r.engine.version);}
      for(let i=a;i<b;i++)translations[i]=r.translations[i-a];
      for(const w of r.warnings||[])if(!warnings.includes(w))warnings.push(w);
      engines.push(r.engine);
      metrics=r.metrics??metrics;
      if(b<request.balloons.length){const tr=expand(translations);onPartial?.(bubbles.map((x,i)=>({...x,tr:tr[i],engine:r.engine.id})));}}
    const engine=engines.at(-1),complete=cacheable&&engines.every(e=>e.id===engine.id&&e.model===engine.model&&e.version===engine.version);
    return {complete,full:{translations,engine,warnings,metrics}};
  }
  class Pipeline {
    constructor(deps) {
      this.deps = deps;
    }
    /** İki görsele yayılmış cümle: ham parçalar tek cümle çevrilir (önbellekli), Türkçesi parçalara bölünür. */
    async translateJoined(texts,signal,previous){const {translator,cache,settings}=this.deps;
      const request=Contract.normalizeRequest({balloons:[{id:'joined',text:Contract.prepareSource(Contract.joinSources(texts),settings.glossary)}],glossary:settings.glossary});
      const description=await translator.describe(signal);
      if(previous?.length) {
        if(description.engine.id==='claude')request.previous=previous;
        if(description.engine.id==='hybrid' && globalThis.MangaFlowHybrid.needsPrior(request))request.previous=previous.slice(-1);
      }
      const identity=await Contract.storageIdentity(description.engine,request);let r=await cache.get('tr',identity,description.engine.version);
      if(signal)abortIfNeeded(signal);
      if(!r){r=await translator.translate(request,signal,description.engine);if(signal)abortIfNeeded(signal);Contract.validate(r.translations,request);if(!r.skipCache)await cache.put('tr',await Contract.storageIdentity(r.engine,request),r,r.engine.version);}
      return { parts:Contract.splitTranslation(r.translations[0],texts), engine:r.engine.id };}
    async readImage(img, signal, timing) {
      const {ocr, cache} = this.deps;
      if (img.naturalWidth > 8192 || img.naturalWidth * img.naturalHeight > 180000000) {
        throw new PermanentError("Görsel güvenli bellek sınırını aşıyor");
      }
      const url = img.currentSrc || img.src;
      let data;
      try {
        const response = await fetch(url, {signal});
        if (!response.ok) throw Error('HTTP ' + response.status);
        const blob = await response.blob();
        if (blob.size > 24 * 1024 * 1024) throw new PermanentError('Görsel 24 MB sınırını aşıyor');
        data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        });
      } catch (error) {
        abortIfNeeded(signal);
        if (error instanceof PermanentError) throw error;
        const requestId = crypto.randomUUID();
        const cancel = () => {
          void chrome.runtime.sendMessage({type: 'cancelImage', requestId}).catch(() => {});
        };
        signal.addEventListener('abort', cancel, {once: true});
        try {
          const response = await chrome.runtime.sendMessage({type: 'imageData', url, requestId});
          if (!response?.ok) throw new PermanentError(response?.error || String(error));
          data = response.result;
        } finally {
          signal.removeEventListener('abort', cancel);
        }
      }
      abortIfNeeded(signal);
      const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data))),b=>b.toString(16).padStart(2,'0')).join('');
      const key=digest;
      abortIfNeeded(signal);
      // Satır geometrisi ve görünüm bilgisi eklendiğinden önceki OCR kayıtları bir kez yenilenir.
      const ocrCacheVersion = ocr.version + '-appearance3';
      let bubbles = await cache.get("ocr", key, ocrCacheVersion);
      timing.ocrCacheHit=!!bubbles;const ocrStart=performance.now();
      if (!bubbles) {
        abortIfNeeded(signal);
        this.deps.warmup?.();
        const res = await ocr.recognize(data, signal);
        abortIfNeeded(signal);
        const grouped = dedupeBubbles(groupLines(dedupeBubbles(res.lines), {rtl: this.deps.rtl}));
        const imageId = hash53(key);
        bubbles = grouped.map((g, i) => ({
          id: `${imageId}-${i}`,
          box: normalizeBox(g.box, res.width, res.height),
          appearanceLines: g.lines.filter(line => (line.text.match(/\p{L}/gu) || []).length >= 4)
            .sort((a, b) => b.box.w - a.box.w).slice(0, 3)
            .map(line => ({box: normalizeBox(line.box, res.width, res.height), text: line.text})),
          text: g.text,
          confidence: g.confidence
        }));
        try {
          bubbles = await sampleBalloonAppearance(data, bubbles, signal);
        } catch {
          abortIfNeeded(signal);
        }
        await cache.put("ocr", key, bubbles, ocrCacheVersion);
      }
      timing.ocrMs = performance.now() - ocrStart;
      return {data, bubbles: sortReadingOrder(bubbles, this.deps.rtl)};
    }
    async process(img, signal, onPartial, isVisible = () => true, imageState = img, contextFor) {
      abortIfNeeded(signal);
      const timing = {started: performance.now(), ocrMs: 0, translationMs: 0, ocrCacheHit: false};
      const {translator, cache, prepared} = this.deps;
      // Ön çeviriden sonra yalnızca OCR sonuçlarını paylaş. Kaynak pikselleri bellekte tutma.
      let bubbles = prepared?.get(imageState);
      let data;
      if (bubbles) {
        timing.ocrCacheHit = true;
      } else {
        ({data, bubbles} = await this.readImage(img, signal, timing));
        abortIfNeeded(signal);
        prepared?.set(imageState, bubbles);
      }
      if (this.deps.settings.translationMode !== 'claude') data = undefined;
      if (bubbles.length === 0){this.deps.onTiming?.({...timing,totalMs:performance.now()-timing.started});return [];}
      // Birden çok balona bölünmüş cümle tek parça çevrilir, Türkçesi balonlara paylaştırılır ("IS IT JUST ME," + "OR HAS THE VP...").
      const groups=Contract.continuationGroups(bubbles),expand=trs=>{const out=new Array(bubbles.length).fill(null);groups.forEach((g,k)=>{if(trs[k]==null)return;const parts=g.length>1?Contract.splitTranslation(trs[k],g.map(i=>bubbles[i].text)):[trs[k]];g.forEach((i,j)=>out[i]=parts[j]);});return out;};
      const request=Contract.normalizeRequest({balloons:groups.map(g=>({id:bubbles[g[0]].id,text:Contract.prepareSource(Contract.joinSources(g.map(i=>bubbles[i].text)),this.deps.settings.glossary)})),glossary:this.deps.settings.glossary});
      const description=await translator.describe(signal);abortIfNeeded(signal);
      for(const warning of description.warnings)this.deps.onWarning?.(warning);
      if ((description.engine.id==='claude'||(description.engine.id==='hybrid' && globalThis.MangaFlowHybrid.needsPrior(request))) && contextFor) {
        const previous = await contextFor(bubbles);
        abortIfNeeded(signal);
        if (previous.length) request.previous = description.engine.id==='hybrid'?previous.slice(-1):previous;
      }
      const identity=await Contract.storageIdentity(description.engine,request),tver=description.engine.version;
      const trStart=performance.now();let response=await cache.get('tr',identity,tver);
      timing.translationCacheHits=response?bubbles.length:0;
      // Claude tek istekte bütün görseli görür (bağlam ve ücret için); balon kırpıntıları ancak önbellekte yoksa hazırlanır.
      const claude=!response&&description.engine.id==='claude',extra=claude?{crops:await balloonCrops(data,bubbles,groups).catch(()=>({}))}:undefined;if(claude)abortIfNeeded(signal);
      if(!response){response=await translateProgressively({request,bubbles,translator,cache,expected:description.engine,signal,expand,extra,plan:claude?[256]:planFor(description.engine.id,isVisible()),
          onPartial:onPartial?(result)=>{abortIfNeeded(signal);if(timing.firstPartialMs==null)timing.firstPartialMs=performance.now()-timing.started;onPartial(result);}:null});
        abortIfNeeded(signal);
        // Yalnızca tüm balonlar aynı motorla çevrildiyse tam yanıt tam istek kimliğiyle önbelleğe girer; kısmi sonuç asla tam sayılmaz.
        if(response.complete&&!response.full.translations.includes(null)){const actualIdentity=await Contract.storageIdentity(response.full.engine,request);await cache.put('tr',actualIdentity,response.full,response.full.engine.version);}
        response=response.full;}
      for(const warning of response.warnings||[])this.deps.onWarning?.(warning);
      if(response.translations.includes(null))this.deps.onWarning?.('Bazı balonlar çevrilemedi; özgün metinleri bırakıldı.');
      const dictionary=Contract.protectedGlossary(request),issues=new Array(bubbles.length).fill(null);
      groups.forEach((g,k)=>{const found=Contract.issue(response.translations[k],request.balloons[k],dictionary);if(found)for(const i of g)issues[i]=found.message;});
      const expanded=expand(response.translations),result=bubbles.map((b,i)=>({...b,tr:expanded[i],issue:issues[i],engine:response.engine.id}));
      abortIfNeeded(signal);this.deps.onResult?.(img,result);timing.engine=response.engine;timing.providerMetrics=timing.translationCacheHits?null:response.metrics;
      timing.translationMs=performance.now()-trStart;this.deps.onTiming?.({...timing,totalMs:performance.now()-timing.started});return result;
    }
  }
  const MAX_ATTEMPTS = 3;
  const MAX_ERRORS = 20;
  function startPage(onDeactivate) {
    const session = new AbortController();
    let settings = { ...DEFAULT_SETTINGS };
    const cache = new Cache();
    const overlay = new OverlayRenderer();
    const ocr = new RealOcr();
    let translator = new RealTranslator(settings);
    let lastEngine='Henüz çeviri yapılmadı';const warnings=[];
    const Memory = globalThis.MangaFlowMemory;
    const memory = new Memory.ChapterMemory();
    let scope = Memory.scope(location.href), seriesTerms = {}, baseSettings = settings;
    let changingSeries = false, scopeRevision = 0;
    const usingMemory = () => settings.translationMode==='hybrid' || (settings.chapterMemory && settings.translationMode === 'claude');
    // Okuyucu önceki bölümü DOM'da bırakabilir. Kaynağı değişen görsel yeni bir watcher durumu alır.
    const chapterOf = new WeakMap();
    function inChapter(img) {
      const state = watcher.states.get(img);
      return !!state && (!chapterOf.has(state) || chapterOf.get(state) === scope.chapter);
    }
    const ordered = () => watcher.tracked().map(t => t.img).filter(img => img.isConnected && inChapter(img)).sort(docOrder);
    const results=new WeakMap();
    const onResult = (_img, result) => { lastEngine = result[0]?.engine || lastEngine; };
    // --- Görsel sınırında bölünen cümleler (webtoon görselleri sabit yükseklikte dilimlenir; balon iki görsele yayılabilir) ---
    const stitchCache=new Map(),stitching=new Set();
    function docOrder(a,b){return a===b?0:a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING?-1:1;}
    /** İki görsel üst üste ve bitişik mi (aynı şeridin ardışık dilimleri). */
    function adjacent(a,b){const r=a.getBoundingClientRect(),q=b.getBoundingClientRect();return r.height>0&&q.height>0&&Math.abs(q.top-r.bottom)<=24&&Math.min(r.right,q.right)-Math.max(r.left,q.left)>Math.min(r.width,q.width)*0.5;}
    async function stitch(prevImg,img){
      const A=results.get(prevImg),B=results.get(img);if(!A?.length||!B?.length)return;
      const ga=Contract.continuationGroups(A).at(-1),gb=Contract.continuationGroups(B)[0];
      const p=A[ga.at(-1)],c=B[gb[0]];
      // Yalnızca alttaki son balon ile üstteki ilk balon, sınıra yakınsa ve cümle açık kalmışsa.
      const r=prevImg.getBoundingClientRect(),q=img.getBoundingClientRect();
      const placed=(b,rect)=>({text:b.text,box:{x:rect.left+b.box.x*rect.width,y:rect.top+b.box.y*rect.height,w:b.box.w*rect.width,h:b.box.h*rect.height}});
      if(p.box.y+p.box.h<0.6||c.box.y>0.4||!Contract.canJoinBalloons(placed(p,r),placed(c,q)))return;
      const parts=[...ga.map(i=>A[i]),...gb.map(i=>B[i])],texts=parts.map(b=>b.text),epoch=memory.epoch;
      const previous=usingMemory()?memory.collect(ordered(),prevImg,settings.memoryDepth):[];
      const sig=generation+':'+hash53(JSON.stringify([texts,previous]));
      let tr=stitchCache.get(sig);
      if(!tr){if(stitching.has(sig))return;stitching.add(sig);const gen=generation;
        try{tr=await pipeline.translateJoined(texts,session.signal,previous);}catch{return;}finally{stitching.delete(sig);}
        if(gen!==generation||epoch!==memory.epoch)return;stitchCache.set(sig,tr);if(stitchCache.size>500)stitchCache.delete(stitchCache.keys().next().value);}
      const byId=new Map(parts.map((b,i)=>[b.id,tr.parts[i]]));
      for(const [im,list] of [[prevImg,results.get(prevImg)],[img,results.get(img)]]){if(!list)continue;const next=list.map(b=>byId.has(b.id)?{...b,tr:byId.get(b.id),engine:tr.engine,issue:null}:b);
        results.set(im,next);
        if(usingMemory() && memory.pages.has(im))memory.pages.set(im,next);
        if(completedElements.has(im)&&im.isConnected)overlay.render(im,next);}
    }
    function stitchAround(img){const list=ordered().filter(i=>results.has(i)&&completedElements.has(i)),k=list.indexOf(img);if(k<0)return;
      if(k>0&&adjacent(list[k-1],img))void stitch(list[k-1],img);if(k<list.length-1&&adjacent(img,list[k+1]))void stitch(img,list[k+1]);}
    const onWarning=message=>{if(!warnings.includes(message)){warnings.push(message);if(warnings.length>10)warnings.shift();}};
    let hybridStats=null;
    const timings=[];const onTiming=t=>{
      if(t.engine?.id==='hybrid')hybridStats=t.translationCacheHits?{cached:true}:t.providerMetrics;
      else if(t.engine)hybridStats=null;
      timings.push(t);if(timings.length>100)timings.shift();};
    const isGemma=()=>settings.translationMode==='ollama';
    let prepared = new WeakMap();
    const makePipeline=()=>new Pipeline({ ocr, translator, cache, warmup, prepared: isGemma() && settings.quickPreview ? prepared : undefined, rtl: settings.readingDirection === "rtl", onTiming, settings, onResult, onWarning });
    let pipeline = makePipeline();
    // Hızlı ön çeviri: OCR + Chrome çevirisi kendi kuyruğunda; bitince aynı görsel TranslateGemma kuyruğuna girer (OCR önbellekten gelir).
    let previewTranslator=null,previewPipeline=null,previews=new WeakMap();
    function resetPreview(){previewQueue.cancelAll({includeRunning:true});previewTranslator?.local?.destroy();previewTranslator=previewPipeline=null;previews=new WeakMap();
      if(isGemma()&&settings.quickPreview&&globalThis.MangaFlowChrome){previewTranslator=new PreviewTranslator(settings);previewPipeline=new Pipeline({ocr,translator:previewTranslator,cache,prepared,rtl:settings.readingDirection==='rtl',settings});}}
    /** TranslateGemma'dan henüz gelmeyen (veya kullanılamayan) balonlarda ön çeviri kalır. */
    function withPreview(img,list){const byId=new Map((previews.get(img)||[]).map(b=>[b.id,b]));return list.map(b=>{const p=b.tr==null?byId.get(b.id):null;return p?.tr?{...b,tr:p.tr,issue:p.issue}:b;});}
    let engineState='Motorlar ilk görselde yüklenir';
    // Motor durumu yalnızca pencere açıkken (getStatus) sorulur; boştaki sekmeler motoru uyandırmaz.
    function pollEngineState(){if(!warmed)return;chrome.runtime.sendMessage({type:'engine',op:'state'}).then(r=>{engineState=r?.result||r?.error||'Motor yanıt vermiyor';}).catch(e=>engineState=e.message);}
    const errors = [];
    const attempts = /* @__PURE__ */ new Map();
    let manualRun=false;
    let completedElements = new WeakSet();
    const retryAfter = new Map();
    let clearing = false;
    let generation = 0;
    const permanentKeys = /* @__PURE__ */ new Set();
    const queue = new TaskQueue(1, (key, err) => {
      if (err instanceof PermanentError) permanentKeys.add(key);
      pushError(key, err);
    });
    const previewQueue = new TaskQueue(2, (key, err) => { if (err instanceof PermanentError && /^Hızlı ön çeviri/.test(err.message)) onWarning(err.message); });
    function pushError(src, err) {
      const message = err instanceof Error ? err.message : String(err);
      const previous = errors.at(-1);
      if (previous?.message === message && Date.now() - previous.time < 5000) {
        previous.time = Date.now();
        return;
      }
      errors.push({ src: src.slice(0, 80), message, time: Date.now() });
      if (errors.length > MAX_ERRORS) errors.shift();
    }
    function applySettings(next) {
      const prevTranslation=JSON.stringify(Contract.options(settings));
      const prevMock = settings.debugMock;
      const prevDirection=settings.readingDirection;
      const wasAuto=settings.autoTranslate, wasMemory=usingMemory();
      baseSettings = sanitizeSettings(next);
      settings = {...baseSettings, glossary: Memory.merge(baseSettings.glossary, seriesTerms)};
      if (wasMemory !== usingMemory()) memory.clear();
      if(wasAuto&&!settings.autoTranslate){manualRun=false;generation++;queue.cancelAll({includeRunning:true});previewQueue.cancelAll({includeRunning:true});}
      // Ön çeviri açıkken TranslateGemma görselleri tek tek bitirir; görünen görsel sırayı paylaşmaz.
      queue.setConcurrency(isGemma()&&settings.quickPreview?1:concurrencyFor(settings.profile));
      overlay.setShowOriginal(settings.showOriginal);
      overlay.setFontScale(settings.fontScale);
      overlay.setMatchTextStyle(settings.matchTextStyle);
      overlay.setMatchTextColor(settings.matchTextColor);
      overlay.setOverlayFont(settings.overlayFont);
      if (settings.debugMock !== prevMock || settings.readingDirection!==prevDirection || JSON.stringify(Contract.options(settings))!==prevTranslation || generation === 0) {
        generation++;queue.cancelAll({includeRunning:true});
        memory.clear();
        stitchCache.clear();
        translator.local?.destroy();translator = new RealTranslator(settings);
        warmed = false;
        prepared = new WeakMap();
        pipeline = makePipeline();
        warnings.length=0;resetPreview();
        completedElements = new WeakSet();
        attempts.clear();
        retryAfter.clear();
        permanentKeys.clear();
        errors.length = 0;
        hybridStats=null;
        lastEngine = 'Henüz çeviri yapılmadı';
        overlay.clear();
        if (settings.autoTranslate || manualRun) feedQueue();
      } else if (!wasAuto && settings.autoTranslate) {
        feedQueue();
      }
    }
    let warmed = false;
    /** İlk OCR önbellek kaçırmasında iki motoru paralel başlat. Sıcak sayfalarda ağır model yükleme. */
    function warmup() {
      if (warmed || session.signal.aborted) return;
      warmed = true;
      const current = translator;
      void current.warmup(session.signal).catch(() => {
        if (translator === current) warmed = false;
      });
    }
    function matchingImages(key) {
      const images = [];
      for (const [img, state] of watcher.states) {
        if (state.key === key && inChapter(img) && state.src === (img.currentSrc || img.src) && img.isConnected) images.push(img);
      }
      return images;
    }
    function schedule(img, prio) {
      const state = watcher.states.get(img);
      if (changingSeries || clearing || !state || !inChapter(img) || completedElements.has(img) || state.src !== (img.currentSrc || img.src)) return;
      const key = state.key;
      if (permanentKeys.has(key) || retryAfter.get(key) > Date.now()) return;
      // Bir anahtarı izleyen birden çok öğe, işlemin bitişini yalnızca bir kez ele alır.
      if (queue.has(key) || previewQueue.has(key)) {
        updatePriority(key);
        return;
      }
      const gen = generation;
      if (previewPipeline && !previews.has(img)) {
        const stage = previewPipeline;
        let sourceState;
        void previewQueue.enqueue(key, prio, async signal => {
          const source = matchingImages(key).find(element => !completedElements.has(element));
          if (!source || gen !== generation || signal.aborted) return;
          sourceState = watcher.states.get(source);
          const result = await stage.process(source, signal, partial => {
            if (gen !== generation || signal.aborted) return;
            for (const target of matchingImages(key)) {
              if (!completedElements.has(target)) overlay.render(target, partial);
            }
          }, () => true, sourceState);
          if (gen !== generation || signal.aborted) return;
          for (const target of matchingImages(key)) {
            if (completedElements.has(target)) continue;
            previews.set(target, result);
            overlay.render(target, result);
          }
        }).then(res => {
          if (gen !== generation || (res !== "done" && res !== "error")) return;
          const targets = matchingImages(key).filter(target => !completedElements.has(target));
          const lines = prepared.get(sourceState);
          for (const target of targets) {
            if (!previews.has(target)) previews.set(target, []);
            if (lines) prepared.set(watcher.states.get(target), lines);
          }
          const next = targets.find(target => watcher.states.get(target).prio !== null) || (manualRun && targets[0]);
          if (next && (settings.autoTranslate || manualRun)) schedule(next, watcher.states.get(next).prio ?? 2);
        });
        return;
      }
      const stage = pipeline;
      void queue.enqueue(key, prio, async signal => {
        const target = matchingImages(key).find(element => !completedElements.has(element));
        if (!target || gen !== generation || signal.aborted) return;
        const job = usingMemory() ? memory.begin(target) : null;
        try {
          const result = await stage.process(target, signal, partial => {
            if (gen !== generation || signal.aborted) return;
            for (const element of matchingImages(key)) {
              if (!completedElements.has(element)) overlay.render(element, withPreview(element, partial));
            }
          }, () => matchingImages(key).some(element => watcher.states.get(element).prio === 0), watcher.states.get(target), job ? bubbles =>
            settings.translationMode==='hybrid' ? (job.epoch===memory.epoch?memory.collect(ordered(),target,1,false,bubbles.map(b=>b.id)):[]) :
            memory.before(ordered,target,settings.memoryDepth,bubbles.map(b=>b.id),signal,job.epoch) : undefined);
          if (gen !== generation || signal.aborted) return;
          for (const element of matchingImages(key)) {
            if (completedElements.has(element)) continue;
            const shown = withPreview(element, result);
            overlay.render(element, shown);
            completedElements.add(element);
            results.set(element, shown);
            if (job && usingMemory()) memory.record(element, result, job.epoch);
            prepared.delete(watcher.states.get(element));
            previews.delete(element);
            stitchAround(element);
          }
          attempts.delete(key);
          retryAfter.delete(key);
        } finally { job?.finish(); }
      }).then(res => {
        if (res !== "error" || gen !== generation) return;
        const n = (attempts.get(key) ?? 0) + 1;
        attempts.set(key, n);
        if (permanentKeys.has(key) || n >= MAX_ATTEMPTS) {
          permanentKeys.add(key);
          retryAfter.delete(key);
          return;
        }
        retryAfter.set(key, Date.now() + 1000 * 2 ** n);
      });
    }
    function updatePriority(key) {
      if (!queue.has(key) && !previewQueue.has(key)) return;
      let priority = Infinity;
      for (const [img, state] of watcher.states) {
        if (state.key !== key || completedElements.has(img)) continue;
        if (state.prio !== null) priority = Math.min(priority, state.prio);
        else if (manualRun) priority = Math.min(priority, 2);
      }
      for (const jobs of [queue, previewQueue]) {
        if (priority === Infinity) jobs.cancel(key);
        else jobs.reprioritize(key, priority);
      }
    }
    const watcher = new ImageWatcher({
      ignore: img => !!img.closest(`#${HOST_ID}`),
      onTrack: state => chapterOf.set(state,scope.chapter),
      onChange: (img, prio) => {
        const {key} = watcher.states.get(img);
        if (queue.has(key) || previewQueue.has(key)) updatePriority(key);
        else if (prio !== null && settings.autoTranslate) schedule(img, prio);
      },
      onRemove: (img, key) => {
        completedElements.delete(img);
        results.delete(img);
        memory.remove(img);
        previews.delete(img);
        updatePriority(key);
        if (!matchingImages(key).length) {
          permanentKeys.delete(key);
          attempts.delete(key);
          retryAfter.delete(key);
        }
        overlay.remove(img);
      }
    });
    // Kaydırma ve takip parametreleri bölüm kimliğini değiştirmez.
    function newChapter() {
      translator.hybrid?.clear();
      manualRun=false;warnings.length=0;
      permanentKeys.clear();
      attempts.clear();
      retryAfter.clear();
      errors.length = 0;
    }
    let navTimers=[];
    async function readSeries() {
      const key = scope.series, revision = ++scopeRevision;
      changingSeries = true;
      let dict = {};
      try {
        if (key) dict = Contract.glossary((await chrome.storage.local.get(key))[key]);
      } catch { onWarning('Seri sözlüğü okunamadı.'); }
      if (revision !== scopeRevision || session.signal.aborted) return;
      seriesTerms = dict;
      changingSeries = false;
      applySettings(baseSettings);
      feedQueue();
    }
    function storageChanged(changes, area) {
      if (area !== 'local' || session.signal.aborted) return;
      if (scope.series && changes[scope.series]) {
        ++scopeRevision;
        changingSeries = false;
        seriesTerms = Contract.glossary(changes[scope.series].newValue);
        applySettings(baseSettings);
      }
      if (changes[KEY]) {
        const opts = Contract.memoryOptions(changes[KEY].newValue);
        if (opts.chapterMemory !== settings.chapterMemory || opts.memoryDepth !== settings.memoryDepth)
          applySettings({...baseSettings,...opts});
      }
    }
    chrome.storage.onChanged.addListener(storageChanged);
    function onNavigate() {
      navTimers.forEach(clearTimeout);
      const next = Memory.scope(location.href);
      if (next.chapter !== scope.chapter) {
        if (!next.series && !scope.series) for (const state of watcher.states.values()) chapterOf.delete(state);
        hybridStats=null;
        const seriesChanged = next.series !== scope.series;
        scope = next;
        memory.clear();
        stitchCache.clear();
        newChapter();
        if (seriesChanged || usingMemory()) {
          generation++;
          queue.cancelAll({includeRunning:true});
          previewQueue.cancelAll({includeRunning:true});
        }
        if (seriesChanged) {
          seriesTerms = {};
          void readSeries();
        }
        return;
      }
      const before=watcher.tracked().map(({img})=>({img,src:img.currentSrc||img.src}));
      if(!before.length)return;
      const check=()=>{if(before.some(({img,src})=>img.isConnected&&(img.currentSrc||img.src)===src))return;navTimers.forEach(clearTimeout);navTimers=[];newChapter();};
      navTimers=[300,1500,4000].map(ms=>setTimeout(check,ms));
    }
    function feedQueue() {
      if (changingSeries || clearing || session.signal.aborted || (!settings.autoTranslate && !manualRun)) return;
      const candidates = [];
      const now = Date.now();
      for (const [img, {key, prio}] of watcher.states) {
        if (!inChapter(img) || (!manualRun && prio === null) || completedElements.has(img) || permanentKeys.has(key)
            || retryAfter.get(key) > now || queue.has(key) || previewQueue.has(key)) continue;
        candidates.push({img, priority: prio ?? 2});
      }
      candidates.sort((a, b) => a.priority - b.priority || Number(previews.has(b.img)) - Number(previews.has(a.img)));
      const scheduled = new Set();
      for (const {img, priority} of candidates) {
        const key = watcher.states.get(img).key;
        if (scheduled.has(key)) continue;
        schedule(img, priority);
        scheduled.add(key);
        if (scheduled.size >= 8) break;
      }
    }
    const feeder = setInterval(feedQueue, 1500);
    const nav = window.navigation;
    const onNavEvent = () => onNavigate();
    nav?.addEventListener("navigatesuccess", onNavEvent);
    if (!nav) {
      window.addEventListener("popstate", onNavEvent);
      window.addEventListener("hashchange", onNavEvent);
    }
    function status() {
      let total = 0, done = 0, failed = 0;
      for (const [img, state] of watcher.states) {
        if (!inChapter(img)) continue;
        total++;
        if (completedElements.has(img)) done++;
        else if (permanentKeys.has(state.key)) failed++;
      }
      return {
        active: true,
        total,
        queued: queue.pendingCount + previewQueue.pendingCount,
        running: queue.runningCount + previewQueue.runningCount,
        done,
        failed,
        ocrEngine: ocr.id,
        translator: translator.id,
        engineState,
        timings: [...timings],
        warnings:[...warnings],lastEngine,hybridStats,
        errors: [...errors],
        settings: baseSettings,
        series: { key: scope.series, label: scope.label, glossary: seriesTerms }
      };
    }
    function onMessage(msg, _s, reply) {
      try {
        switch (msg.type) {
          case "getStatus":
            pollEngineState();reply({ ok: true, status: status() });
            break;
          case "translateNow":
            manualRun = true;
            permanentKeys.clear();
            attempts.clear();
            retryAfter.clear();
            errors.length = 0;
            feedQueue();
            reply({ ok: true, status: status() });
            break;
          case "settingsChanged":
            applySettings(msg.settings);
            reply({ ok: true, status: status() });
            break;
          case "saveSeries":
            if (!scope.series || scope.series !== msg.key) throw Error('Seri değişti. Menüyü yeniden açın.');
            {
              const key = scope.series, terms = Contract.glossary(msg.glossary);
              const write = Object.keys(terms).length ? chrome.storage.local.set({[key]:terms}) : chrome.storage.local.remove(key);
              void write.then(() => {
                if (scope.series === key && !session.signal.aborted) {
                  seriesTerms = terms;
                  applySettings(baseSettings);
                }
                reply({ok:true,status:status()});
              }).catch(err=>reply({ok:false,error:err.message}));
              return true;
            }
          case "chapterPreview":
            reply({ok:true, pairs:usingMemory() ? memory.collect(ordered(),memory.last,settings.translationMode==='hybrid'?1:settings.memoryDepth,true) : []});
            break;
          case "clearChapter":
            translator.hybrid?.clear();
            memory.clear();
            stitchCache.clear();
            reply({ok:true});
            break;
          case "clearCache":
            translator.hybrid?.clear();
            memory.clear();
            clearing = true;
            generation++;
            manualRun = false;
            queue.cancelAll({includeRunning: true});
            prepared = new WeakMap();
            pipeline = makePipeline();
            resetPreview();
            void cache.clear().then(() => {
              attempts.clear();
              permanentKeys.clear();
              retryAfter.clear();
              stitchCache.clear();
              errors.length = 0;
              warnings.length = 0;
              completedElements = new WeakSet();
              overlay.clear();
              reply({ok: true, status: status()});
            }).catch(error => reply({ok: false, error: String(error)}))
              .finally(() => { clearing = false; });
            return true;
          case "deactivate":
            onDeactivate();
            reply({ ok: true });
            break;
        }
      } catch (e) {
        reply({ ok: false, error: e instanceof Error ? e.message : String(e) });
      }
      return false;
    }
    chrome.runtime.onMessage.addListener(onMessage);
    function destroy() {
      generation++;
      session.abort();
      chrome.runtime.onMessage.removeListener(onMessage);
      nav?.removeEventListener("navigatesuccess", onNavEvent);
      window.removeEventListener("popstate", onNavEvent);
      window.removeEventListener("hashchange", onNavEvent);
      chrome.storage.onChanged.removeListener(storageChanged);
      navTimers.forEach(clearTimeout);
      watcher.stop();
      queue.cancelAll({ includeRunning: true });previewQueue.cancelAll({ includeRunning: true });previewTranslator?.local?.destroy();
      clearInterval(feeder);
      overlay.destroy();translator.local?.destroy();
      void cache.close();
    }
    const initialGeneration = generation;
    void loadSettings().catch(() => DEFAULT_SETTINGS).then(async (s) => {
      if (session.signal.aborted) return;
      if (generation === initialGeneration) baseSettings = s;
      await readSeries();
      if (!session.signal.aborted) watcher.start();
    });
    return destroy;
  }
  function start() {
    window.__mangaflow?.destroy();
    let stopPage, stopped = false, revision = 0;
    function applyPower(enabled) {
      if (enabled) stopPage ??= startPage(destroy);
      else {
        stopPage?.();
        stopPage = undefined;
      }
    }
    function onStorage(changes, area) {
      if (area !== 'local' || !changes[ENABLED_KEY]) return;
      revision++;
      applyPower(changes[ENABLED_KEY].newValue !== false);
    }
    function destroy() {
      stopped = true;
      chrome.storage.onChanged.removeListener(onStorage);
      applyPower(false);
      delete window.__mangaflow;
    }
    window.__mangaflow = { destroy };
    chrome.storage.onChanged.addListener(onStorage);
    const initialRevision = revision;
    void chrome.storage.local.get(ENABLED_KEY).then(stored => {
      if (!stopped && revision === initialRevision) applyPower(stored[ENABLED_KEY] !== false);
    }).catch(() => {});
  }
  start();
})();

