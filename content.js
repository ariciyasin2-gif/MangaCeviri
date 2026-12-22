(function() {
  "use strict";
  const {DEFAULT_SETTINGS, sanitizeSettings} = globalThis.MangaFlowTranslation;
  const {Cache, RemoteCache, removeSiteCache, TaskQueue, PermanentError, Corrections} = globalThis.MangaFlowStore || {};
  const KEY = "mangaflow.settings";
  const ENABLED_KEY = "mangaflow.enabled";
  const CLAUDE_KEY = "mangaflow.claudeKey";
  const CLAUDE_KEY_VERIFIED = "mangaflow.claudeKeyVerified";
  class ClaudeCredentialError extends Error {
    constructor(message, revision, stale) {
      super(message);
      this.revision = revision;
      this.stale = stale;
    }
  }
  class ClaudeMemoryChanged extends Error {
    constructor(memory) {
      super('Bölüm hafızası ayarı değişti.');
      this.memory = memory;
    }
  }
  class ClaudeDeferred extends Error {}
  // Aynı istek daha önce gönderildi ve tam sonucu alınamadı: ücretlenmiş olabilir, yalnızca elle yeniden gönderilir.
  class ClaudeHeld extends Error {
    constructor() { super('Önceki Claude isteği tamamlanmadığı için kendiliğinden yeniden gönderilmedi.'); }
  }
  const CLAUDE_RETRY = 'Claude çevirisi tamamlanamadı. Yeniden denemek için Geçerli sayfayı çevir düğmesini kullanın.';
  async function loadSettings() {
    const r = await chrome.storage.local.get(KEY);
    return sanitizeSettings(r[KEY]);
  }
  // OCR ve çeviri motor tarafında ayrı şeritlerde çalışır; 2 görev, bir görselin OCR'ını öncekinin çevirisiyle örtüştürür.
  function concurrencyFor(profile) {
    return profile === "fast" ? 3 : 2;
  }
  // Yanıt gelmemesi (servis çalışanı yeniden başladı) ve çeviri çalışanının çökmesi de geçicidir; zaman aşımı kalıcı sayılır.
  const TRANSIENT_ENGINE=/^Çeviri çalışanı durdu|message port closed|Receiving end does not exist|Could not establish connection/;
  // Motor kuyruğu dolu (busy) geçicidir (ör. birden çok sekme): kalıcı hata sayılmaz, yeniden denenir.
  async function engine(op,payload,signal){const requestId=crypto.randomUUID();const cancel=()=>{void chrome.runtime.sendMessage({type:'engine',op:'cancel',requestId}).catch(()=>{});};signal?.addEventListener('abort',cancel,{once:true});try{if(signal)abortIfNeeded(signal);const r=await chrome.runtime.sendMessage({type:'engine',op,requestId,...payload});if(signal)abortIfNeeded(signal);if(!r?.ok)throw r?.busy||!r||TRANSIENT_ENGINE.test(r.error||'')?new Error(r?.error||'Motor yanıt vermedi'):new PermanentError(r.error);return r.result;}finally{signal?.removeEventListener('abort',cancel);}}
  // OCR önbelleği sürüm taşır; model değişince eski sonuçlar kullanılmaz.
  class RealOcr {
    id = 'PP-OCR (PaddleOCR) / İngilizce';
    version = 'ppocr-v6tdet-en5rec-v4';
    recognize(data, signal) {
      return engine('ocr', {data}, signal);
    }
  }
  const Contract=globalThis.MangaFlowTranslation;
  // Offscreen motoru 'chrome' modunu tanımaz: Chrome yerleşik çeviri kullanılamadığında OPUS-MT seçeneğiyle çağrılır.
  function engineOptions(settings){return ['chrome','claude','hybrid'].includes(settings.translationMode)?{...settings,translationMode:'opus'}:settings;}
  // Offscreen belgesindeki Chrome çevirisi: görsel bırakılınca (iptal) oradaki çeviri de durdurulur.
  async function offscreenChrome(request,signal){
    const requestId=crypto.randomUUID(),cancel=()=>void chrome.runtime.sendMessage({type:'chromeTranslator',op:'cancel',requestId}).catch(()=>{});
    if(signal)abortIfNeeded(signal);
    signal?.addEventListener('abort',cancel,{once:true});
    try{const r=await chrome.runtime.sendMessage({type:'chromeTranslator',op:'translate',request,requestId});if(signal)abortIfNeeded(signal);if(!r?.ok)throw Error(r?.error||'Chrome çevirisi yanıt vermedi');return r.result;}
    finally{signal?.removeEventListener('abort',cancel);}
  }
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
      if(this.settings.translationMode==='claude'){const revision=this.credentialRevision?.(),r=await chrome.runtime.sendMessage({type:'claudeStatus'}).catch(e=>({ok:false,error:e.message}));if(signal)abortIfNeeded(signal);
        if(r?.ok&&r.result.ready)return {engine:r.result.engine,warnings:[]};const reason=r?.result?.reason||r?.error||'Claude bağlantısı hazır değil.';
        if(!this.settings.allowOpusFallback || (r?.result?.code==='credential' && revision!==this.credentialRevision?.()))
          throw r?.result?.code==='credential' ? new ClaudeCredentialError(reason,revision) : Error(reason);
        const d=await this.identify(options,signal);return {...d,warnings:[reason+' İzninizle OPUS-MT kullanıldı.',...(d.warnings||[])]};}
      if(this.settings.translationMode!=='chrome')return this.identify(options,signal);
      const status=await this.chromeStatus(signal);if(signal)abortIfNeeded(signal);this.where=status.where;
      if(status.state==='available')return {engine:this.chromeApi.engineInfo(),warnings:[]};
      const d=await this.identify(options,signal);return {...d,warnings:[this.chromeApi?.fallbackMessage(status.state)||'Chrome yerleşik çeviri bu tarayıcıda yok; OPUS-MT kullanıldı.',...(d.warnings||[])]};}
    async translate(request,signal,expected,extra){const options=engineOptions(this.settings);
      if(this.hybrid)return this.hybrid.translate(request,this.settings,expected,signal,extra?.draft);
      if(expected?.id==='claude')return this.translateClaude(request,signal,expected,extra,options);
      if(expected?.id!=='chrome')return engine('translate',{request,options,expected},signal);
      try{if(this.where==='offscreen'){return await offscreenChrome(request,signal);}
        return await this.local.translate(request,signal);}
      catch(e){if(signal?.aborted)throw e;this.ready=null;const r=await engine('translate',{request,options},signal);return {...r,warnings:[...(r.warnings||[]),'Chrome yerleşik çeviri bu görselde başarısız oldu; OPUS-MT kullanıldı. '+(e.message||e)]};}}
    /** Claude API: metin ve balon kırpıntıları servis çalışanına gider (anahtar orada); hata olursa görsel OPUS-MT ile çevrilir. */
    async translateClaude(request,signal,expected,extra,options){const requestId=crypto.randomUUID(),cancel=()=>chrome.runtime.sendMessage({type:'claudeCancel',requestId}).catch(()=>{});signal?.addEventListener('abort',cancel,{once:true});
      const revision=this.credentialRevision?.();
      try {
        if(signal)abortIfNeeded(signal);
        extra?.onStart?.();
        const r=await chrome.runtime.sendMessage({type:'claudeTranslate',request,crops:extra?.crops||{},memory:extra?.memory,expected,requestId});
        if(signal)abortIfNeeded(signal);
        if(r?.ok)return r.result;
        if(r?.code==='memoryChanged')throw new ClaudeMemoryChanged(r.memory);
        const message=r?.error||'Claude yanıt vermedi';
        throw r?.code==='credential' ? new ClaudeCredentialError(message,revision,r.stale) : Error(message);
      }
      catch(e){if(signal?.aborted||e instanceof ClaudeMemoryChanged||e instanceof ClaudeDeferred||!this.settings.allowOpusFallback||
          (e instanceof ClaudeCredentialError && (e.stale || revision!==this.credentialRevision?.())))throw e;const r=await engine('translate',{request:{balloons:request.balloons,glossary:request.glossary},options},signal);return {...r,warnings:[...(r.warnings||[]),'Claude çevirisi bu görselde başarısız oldu; izninizle OPUS-MT kullanıldı. '+(e.message||e)]};}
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
      return offscreenChrome(request,signal);}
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
            // Tembel yükleyici yalnızca <picture> içindeki <source> adresini değiştirebilir; görselin kendi özniteliği değişmez.
            else if (t instanceof HTMLSourceElement && t.parentElement instanceof HTMLPictureElement) t.parentElement.querySelectorAll("img").forEach((i) => this.reset(i));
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
      const onLoad=()=>{
        const state=this.states.get(img);
        if (state && state.src===(img.currentSrc||img.src) &&
            state.key===imageKey(state.src,img.naturalWidth,img.naturalHeight)) {
          this.opts.onReload?.(img,state);
          return;
        }
        this.drop(img);
        this.consider(img);
      };
      img.addEventListener('load',onLoad);
      this.stopWaiting(img);
      const src = img.currentSrc || img.src;
      this.states.set(img, { onLoad, visible: false, near: false, prio: null, src,
        key: imageKey(src, img.naturalWidth, img.naturalHeight) });
      this.opts.onTrack?.(this.states.get(img),img);
      this.ioVisible?.observe(img);
      this.ioNear?.observe(img);
    }
    reset(img) {
      const s = this.states.get(img);
      if (s && s.src === (img.currentSrc || img.src) && s.key === imageKey(s.src,img.naturalWidth,img.naturalHeight)) return;
      this.drop(img);
      this.consider(img);
    }
    drop(img) {
      this.stopWaiting(img);
      const state=this.states.get(img);if(!state)return;img.removeEventListener("load",state.onLoad);this.states.delete(img);
      state.reloadController?.abort();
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
  // Oyun durum penceresi: "HP 12,345/12,345", "STR: 45  AGI: 30", "Remaining points: 0"; bir satırda birden çok değer olabilir.
  const STAT = "HP|MP|XP|EXP|SP|LVL?|LEVEL|ATK|DEF|STR|AGI|INT|VIT|PER|SENSE|DEX|LUK|LUCK|SPD|MANA|HEALTH|STAMINA|FATIGUE|RANK|SCORE|POINTS?|STRENGTH|AGILITY|VITALITY|INTELLIGENCE|PERCEPTION";
  const STATUS_LINE = new RegExp(`^(?:[-•·*]\\s*)?(?:(?:(?:${STAT})\\b[\\s:+=.\\-]*|(?!(?:${STAT})\\b)\\p{L}[\\p{L}'’\\-]*(?:\\s\\p{L}[\\p{L}'’\\-]*){0,2}\\s*[:=]\\s*)[+\\-]?\\d[\\d.,\\s/%+\\-]*)+$`, "iu");
  const STAT_LABEL = new RegExp(`^(?:${STAT})[.:：]?$`, "i");
  // Durum kısaltması yalnızca ilk dalla eşleşir ve satır uzunluğu sınırlıdır; uzun, kötü niyetli bir satır kalıbı yavaşlatamaz.
  const statusLine = t => t.trim().length <= 120 && STATUS_LINE.test(t.trim());
  // Tam durum satırı: sayılı değer, "Name: Sung Jinwoo", "[STATUS]", "[Quest] Daily training 0/100", "Push-ups 0/100".
  const KEY_VALUE = /^(?:[-•·*]\s*)?[\[(<【]?\p{L}[\p{L}'’.\-]*[\])>】]?(?:\s+[\p{L}'’.\-]+){0,2}\s*[:：]\s*[\p{L}\p{N}\[("'“+\-]/u;
  const PROGRESS = /^(?:[-•·*]\s*)?[\p{L}\[<【][^\d]{0,40}[\[(]?\d[\d.,]*\s*\/\s*\d[\d.,]*\s*(?:%|[a-z]{1,3})?[\])]?$/iu;
  const statusRow = t => statusLine(t) || KEY_VALUE.test(t.trim()) || PROGRESS.test(t.trim()) || /^[\[<【]\s*\p{L}[^\]>】]{1,29}[\]>】]/u.test(t.trim());
  // Yalnız sayı parçası: "32", "12,345/12,345", "[0/100]", "0/10km", "75%", "12:30"; rakamın yanında okunan O ("1OO") sıfırdır.
  const NUMERIC = /^[\[(]?[+\-]?\d[\d.,]*(?:\s*[/~:]\s*\d[\d.,]*)?\s*(?:%|[a-z]{1,3}\.?)?[\])]?$/i;
  const numericFragment = t => NUMERIC.test(t.trim().replace(/[\dOo.,/]+/g, m => /\d/.test(m) ? m.replace(/[Oo]/g, "0") : m));
  // Tek rakam ("1") çizgiden de okunur; iki rakam ya da "/" "%" taşıyan değer güçlüdür.
  const strongNumber = t => /\d\D?\d|[/%]/.test(t);
  // Etiket: harf içerir, rakam içermez, en çok 4 kelime, cümle sonu noktalaması yok ("Remaining points", "[Quest] Daily training").
  const labelLike = t => /\p{L}/u.test(t) && !/\d/.test(t) && t.trim().split(/\s+/).length <= 4 && !/[.!?…,;]["'”’)]*$/u.test(t.trim());
  // Güçlü etiket: iki noktayla biter ("NAME:") ya da tek başına durum kısaltmasıdır ("HP", "LV.").
  const strongLabel = t => /^[\[(]?\p{L}[^:：]{0,30}[:：]$/u.test(t.trim()) || STAT_LABEL.test(t.trim());
  /** Sayı, güçlü etikete ya da (iki rakamlıysa) kısa etikete bağlanır; metin değeri yalnızca aynı satırdaki "NAME:" gibi etikete bağlanır. */
  function fitsValue(label, value, below) {
    if (numericFragment(value)) return strongLabel(label) || labelLike(label) && strongNumber(value);
    return !below && /[:：]$/.test(label.trim()) && !/[:：]$/.test(value.trim()) && !statusRow(value) && value.trim().split(/\s+/).length <= 6;
  }
  // Kısa replik sesleri: tek başına noktalamasız da geçer ("WAIT", "UGH"); english-words.js yüklenmese de tanınır.
  const SPEECH = new Set(("no go hi hey ah oh huh why yes run help wait stop what ok okay wow ugh ow hmm hah heh hehe haha ahaha hoho aah ahh ohh ooh uhh umm " +
    "ouch oops phew whew whoa yikes geez jeez sheesh tch tsk hmph argh gah bah ack eek yay yeah yep yup nope nah psst shh pfft grr kuh keuk heuk huk " +
    "hyung noona oppa unnie sunbae ahjussi ajussi senpai sensei").split(" "));
  // Sözlükteki iki harfli girdilerin çoğu parça ya da yabancı kelimedir ("es"); yalnız bu listeler kelime sayılır.
  // SHORT_ALONE tek başına da replik olur ("ME?", "UH..."), diğerleri yalnız cümle içinde ("IS IT?").
  const SHORT_ALONE = new Set("aw eh ha hm me so uh um up us we ya yo".split(" "));
  const SHORT_WORDS = new Set([...SHORT_ALONE, ..."a i am an as at be by do he if in is it my of on or to".split(" ")]);
  let englishWords;
  function known(x) {
    if (SPEECH.has(x)) return true;
    if (x.length <= 2) return SHORT_WORDS.has(x);
    // english-words.js ilk kullanımda Set olur; yüklenmemişse yalnız yukarıdaki listeler kullanılır.
    englishWords ??= new Set(typeof globalThis.MangaFlowEnglishWords === "string" ? globalThis.MangaFlowEnglishWords.split(" ") : []);
    return englishWords.has(x);
  }
  // Uzatılmış ses: "NOOO" → "no", "HUHHH" → "huh"; "NNN" tek harfe iner ve hiçbir kelimeye uymaz. Çift harf ("IIN") kısaltılmaz.
  const variants = w => [w, w.replace(/(\p{L})\1{2,}/gu, "$1$1"), w.replace(/(\p{L})\1{2,}/gu, "$1")].filter(x => x.length >= Math.min(2, w.length));
  function knownWord(w) {
    const [base, tail] = w.split(/['’]/);
    // Kısaltma: "DON'T", "I'M", "ISN'T".
    if (tail !== undefined) return /^(?:s|t|d|m|ll|re|ve)$/.test(tail) && (known(base) || tail === "t" && known(base.replace(/n$/, "")));
    return variants(w).some(known);
  }
  /** Kısa gerçek replik: her parça bilinen kelime ya da ünlem, harf dışında yalnız konuşma noktalaması; harf boyu karışık parça ("CaN") gürültüdür. */
  function speechLine(t) {
    // Kekeleme: "N-NO!" → "NO!", "W-WHAT?!" → "WHAT?!".
    const s = t.trim().replace(/(?<!\p{L})(\p{L}{1,2})-(?=\1)/giu, "");
    if (!/^[\p{L}'’‘\s.,!?…~"“”()\-–—]+$/u.test(s)) return false;
    // Büyük/küçük biçimi benzer harfler (u/U, o/O, s/S, w/W...) OCR'da karışır, harf boyu denetimine girmez: "HuH?" geçer, "CaN" geçmez.
    const caseOk = w => { const x = w.replace(/[ckopsuvwxz]/gi, ""); return x === x.toUpperCase() || x.slice(1) === x.slice(1).toLowerCase(); };
    const words = (s.match(/\p{L}+(?:['’]\p{L}+)?/gu) || []).map(w => caseOk(w) ? w.toLowerCase() : null);
    if (!words.length || words.length > 5 || !words.every(w => w && knownWord(w))) return false;
    // Noktalamasız satır ünlem ya da 3+ harfli kelime ister: "MOVE" ve çizgilerden okunan "ILL", "I I" elenir; "MOVE!", "OH NO" kalır.
    const punct = /[!?.…~]/.test(s);
    if (words.length > 1) return punct || words.some(w => w.length > 2 || variants(w).some(x => SPEECH.has(x)));
    // Tek kelimede iki harfli olan yalnız replik olabilenlerdendir: "ME?" kalır, "TO?" elenir.
    const [w] = words;
    return /['’]/.test(w) ? punct : variants(w).some(x => SPEECH.has(x) || punct && (x.length > 2 ? known(x) : SHORT_ALONE.has(x)));
  }
  /** Tek satırlık düşük güvenli grup: kısa replik ve durum satırı 50 güvende, ünlem/soru işaretli replik 45'te de kalır. */
  const keepShort = (t, c) => c >= 50 && (statusRow(t) || speechLine(t)) || /[!?…]|\.\./.test(t) && speechLine(t);
  /** Çizimden gelen "|/=~" gibi gürültü satırlarını eler; harf oranı düşük satır metin değildir. */
  function looksLikeText(t) {
    const chars = t.replace(/\s/g, "").replace(/[.,!?'"…\-]/g, "");
    const letters = (t.match(/\p{L}/gu) ?? []).length;
    // Sayısı çok durum satırı ("STR: 45  AGI: 30", "- Push-ups: [0/100]") harf oranına takılmaz.
    if (statusLine(t) || PROGRESS.test(t.trim())) return true;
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
  /** b, a'nın sağında ve aynı satırdadır: dikeyde örtüşür, boyları yakındır, aradaki boşluk satır boyunun 12 katını aşmaz. */
  function rightOf(a, b) {
    const mh = Math.min(a.h, b.h), gap = b.x - (a.x + a.w);
    return verticalOverlap(a, b) >= 0.6 * mh && Math.max(a.h, b.h) <= 1.6 * mh && gap >= -0.25 * mh && gap <= 12 * mh;
  }
  /**
   * Durum penceresinde değer, etiketinden ayrı kutu olarak okunur: "HP" + "12,345/12,345", "NAME:" + "SUNG JINWOO" (sağda), "LEVEL" / "32" (altta).
   * Etiket ve değeri tek birim (satır) olur. Sahipsiz tek rakam çizgi gürültüsü olabilir, atılır.
   */
  function rowUnits(ls, gapFactor) {
    const partner = new Map(), taken = new Set();
    const pair = (i, j) => { partner.set(i, j); taken.add(i).add(j); };
    const byX = ls.map((_, i) => i).sort((a, b) => ls[a].box.x - ls[b].box.x);
    for (const i of byX) {
      if (taken.has(i) || numericFragment(ls[i].text)) continue;
      const next = byX.find((j) => j !== i && rightOf(ls[i].box, ls[j].box));
      if (next !== undefined && !taken.has(next) && fitsValue(ls[i].text, ls[next].text)) pair(i, next);
    }
    for (const j of byX) {
      if (taken.has(j) || !numericFragment(ls[j].text)) continue;
      const b = ls[j].box;
      let above;
      for (const i of byX) {
        const a = ls[i].box, mh = Math.min(a.h, b.h), gap = b.y - (a.y + a.h);
        if (i === j || taken.has(i) || gap < -0.25 * mh || gap > gapFactor * mh || Math.max(a.h, b.h) > 2.5 * mh
            || horizontalOverlap(a, b) < 0.5 * Math.min(a.w, b.w)) continue;
        if (above === undefined || a.y > ls[above].box.y) above = i;
      }
      if (above !== undefined && fitsValue(ls[above].text, ls[j].text, true)) pair(above, j);
    }
    const units = [];
    ls.forEach((l, i) => {
      if (taken.has(i) && !partner.has(i)) return;
      const lines = partner.has(i) ? [l, ls[partner.get(i)]] : [l];
      if (lines.length === 1 && numericFragment(l.text) && !strongNumber(l.text)) return;
      units.push({ lines, box: lines.reduce((box, x) => unionBox(box, x.box), l.box), status: lines.length > 1 || statusRow(l.text) });
    });
    return units;
  }
  function groupLines(lines, opts = {}) {
    const { minConfidence = 45, minLineConfidence = 30, minLetters = 2, gapFactor = 0.9, overlapRatio = 0.25, singleLineConfidence = 70 } = opts;
    const ls = lines.filter((l) => l.text.trim().length > 0 && l.confidence >= minLineConfidence && l.box.w > 0 && l.box.h > 0
      && (looksLikeText(l.text) || numericFragment(l.text)));
    const units = rowUnits(ls, gapFactor);
    // Dikey komşuları tararken eşit koordinatlı balonların özgün sırasını koru.
    const byY = units.map((_, index) => index).sort((a, b) => units[a].box.y - units[b].box.y);
    const link = (apart = () => false) => {
      const uf = new UnionFind(units.length);
      for (let first = 0; first < byY.length; first++) {
        const i = byY[first], a = units[i].box;
        if (apart(i)) continue;
        for (let second = first + 1; second < byY.length; second++) {
          const j = byY[second];
          const b = units[j].box;
          if (b.y > a.y + a.h * (1 + gapFactor)) break;
          if (apart(j)) continue;
          const ho = horizontalOverlap(a, b);
          if (ho / Math.min(a.w, b.w) < overlapRatio) continue;
          // Balonun yanındaki büyük SFX ("WHOOSH") satır yüksekliğiyle ayrılır: aynı balonun satırları benzer boydadır.
          if (Math.max(a.h, b.h) > 2.5 * Math.min(a.h, b.h)) continue;
          const gap = Math.max(0, Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h));
          if (gap <= gapFactor * Math.min(a.h, b.h) && Math.abs((a.x+a.w/2)-(b.x+b.w/2)) < Math.max(a.w,b.w)*0.35 && Math.abs(a.y-b.y)>Math.min(a.h,b.h)*0.4) uf.union(i, j);
        }
      }
      return uf;
    };
    let uf = link();
    // Durum penceresi: kümede en az iki tam satır ("Level: 32", "HP" + değer) varsa her satır ayrı balon kalır; aradaki düz metin kendi içinde birleşir.
    const root = units.map((_, i) => uf.find(i)), rows = new Map();
    units.forEach((u, i) => { if (u.status) rows.set(root[i], (rows.get(root[i]) || 0) + 1); });
    if ([...rows.values()].some((n) => n > 1)) uf = link((i) => units[i].status && rows.get(root[i]) > 1);
    const clusters = /* @__PURE__ */ new Map();
    units.forEach((u, i) => {
      const r = uf.find(i);
      const arr = clusters.get(r);
      if (arr) arr.push(u);
      else clusters.set(r, [u]);
    });
    const out = [];
    for (const cluster of clusters.values()) {
      cluster.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
      const group = cluster.flatMap((u) => u.lines);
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
      // Yalnız sayıdan oluşan grup ("1234", "O/1OO") çeviriye tek başına gitmez.
      if (confidence < minConfidence || letters < minLetters || group.every((l) => numericFragment(l.text))) continue;
      // Çizim çizgileri tek satırlık, düşük güvenli "ES", "NNN", "CaN A |" gibi sahte balonlar üretir; kısa gerçek replik ve durum satırı kalır.
      const words = (text.match(/\p{L}{3,}/gu) ?? []).length;
      if (cluster.length === 1 && confidence < singleLineConfidence && words < 2 && !keepShort(text, confidence)) continue;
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
    return rows.flatMap((r) => {
      // Satırı açan yüksek öğe (uzun balon) bir yanda kalıyorsa yanındakiler kendi aralarında satır satır okunur:
      // iki sütunlu durum penceresi sütun sütun dizilmez. Öğe ortadaysa ya da yanındakiler tek satırsa sıra eskisiyle aynıdır.
      const [first, ...rest] = r, xs = rest.map((it) => it.box.x);
      const lead = rtl ? first.box.x > Math.max(...xs) : first.box.x < Math.min(...xs);
      const tail = rtl ? first.box.x < Math.min(...xs) : first.box.x > Math.max(...xs);
      if (rest.length > 1 && (lead || tail)) {
        const inner = sortReadingOrder(rest, rtl);
        return lead ? [first, ...inner] : [...inner, first];
      }
      return r.sort((a, b) => rtl ? b.box.x - a.box.x : a.box.x - b.box.x);
    });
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
  function pixelBudget(gb = globalThis.navigator?.deviceMemory || 4) {
    return (gb <= 2 ? 16 : gb <= 4 ? 32 : gb <= 8 ? 64 : 96) * 1e6;
  }
  // Aynı URL altındaki değişiklikleri küçük bir piksel iziyle ayır.
  // Okunamayan (CORS) resimlerde bayt özeti yolunu kullan.
  async function imageSource(img, signal) {
    if (!img.complete || typeof OffscreenCanvas !== 'function') return null;
    const width = img.naturalWidth, height = img.naturalHeight;
    try {
      const c = new OffscreenCanvas(Math.min(192,width), Math.min(2048,Math.ceil(192*height/width)));
      const ctx = c.getContext('2d',{willReadFrequently:true});
      ctx.drawImage(img,0,0,c.width,c.height);
      const pixels = ctx.getImageData(0,0,c.width,c.height).data;
      const hash = await digestOf(pixels);
      abortIfNeeded(signal);
      return {source:img, width, height, key: imageKey(img.currentSrc || img.src,width,height)+'-'+hash};
    } catch (error) {
      abortIfNeeded(signal);
      return null;
    }
  }
  async function digestOf(bytes) {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
    return Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('');
  }
  async function imageContentKey(source,read) {
    return source?.key || await digestOf(new TextEncoder().encode(await read()));
  }
  // En az bir balonda okunabilir metin yoksa OCR sonucu başarı sayılmaz (eski önbellekteki boş diziler dahil).
  function usableBubbles(bubbles) {
    return Array.isArray(bubbles) && bubbles.some(b => typeof b?.text === 'string' && b.text.trim());
  }
  // Kalıcı hata: otomatik yeniden OCR ya da ücretli çeviri yapılmaz; "Geçerli sayfayı çevir" ile elle yeniden denenir.
  function noTextError() {
    const error = new PermanentError('Bu görselde okunabilir yazı bulunamadı. Yeniden denemek için Geçerli sayfayı çevir düğmesini kullanın.');
    error.code = 'no-text';
    error.manualRetry = true;
    return error;
  }
  // Görünüm ve kırpma aynı bitmap'i kullanır. Sayfaya ait resim kapatılmaz.
  function pictureSource(loaded, read) {
    let bitmap;
    return {
      async get() {
        if (loaded) return loaded;
        if (!bitmap) bitmap = await createImageBitmap(await dataBlob(await read()));
        return {source:bitmap, width:bitmap.width, height:bitmap.height};
      },
      close() { bitmap?.close?.(); bitmap = null; }
    };
  }
  /** Claude için her balon grubunun kırpıntısı (JPEG, uzun kenar ≤ 800 px): süslü yazıda OCR hatalarını görerek düzeltir. */
  async function balloonCrops(picture,bubbles,groups,signal){if(typeof createImageBitmap!=='function'||typeof OffscreenCanvas!=='function')return {};
    const {source:bmp,width:W,height:H}=await picture.get(),out={};
    for(const g of groups){abortIfNeeded(signal);let x0=1,y0=1,x1=0,y1=0;for(const i of g){const b=bubbles[i].box;x0=Math.min(x0,b.x);y0=Math.min(y0,b.y);x1=Math.max(x1,b.x+b.w);y1=Math.max(y1,b.y+b.h);}
        const pad=Math.max(12,0.25*Math.min((x1-x0)*W,(y1-y0)*H)),sx=Math.max(0,x0*W-pad),sy=Math.max(0,y0*H-pad),sw=Math.min(W,x1*W+pad)-sx,sh=Math.min(H,y1*H+pad)-sy;if(sw<8||sh<8)continue;
        const k=Math.min(1,800/Math.max(sw,sh)),c=new OffscreenCanvas(Math.max(1,Math.round(sw*k)),Math.max(1,Math.round(sh*k))),g2=c.getContext('2d');g2.fillStyle='#fff';g2.fillRect(0,0,c.width,c.height);g2.drawImage(bmp,sx,sy,sw,sh,0,0,c.width,c.height);
        const bytes=new Uint8Array(await (await c.convertToBlob({type:'image/jpeg',quality:0.85})).arrayBuffer());let s='';for(let i=0;i<bytes.length;i+=32768)s+=String.fromCharCode(...bytes.subarray(i,i+32768));out[bubbles[g[0]].id]=btoa(s);}
    return out;}
  /** Yerel, sınırlı boyutta piksel örnekleri. Balon zemini ve OCR satırlarının yazısı ayrı ölçülür. */
  async function sampleBalloonAppearance(picture, bubbles, signal, settings) {
    const appearance = globalThis.MangaFlowOverlay;
    if (!appearance || typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function' || !bubbles.length) return bubbles;
    const fonts = globalThis.MangaFlowFonts;
    const matcher = globalThis.MangaFlowFontMatcher;
    const candidates = !settings.overlayFont && settings.matchTextStyle !== false && matcher && fonts && bubbles.some(b => b.appearanceLines?.length) ? await fonts.candidates() : [];
    abortIfNeeded(signal);
    const bmp = await picture.get();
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
      ctx.drawImage(bmp.source, x, y, w, h, 0, 0, dw, dh);
      return ctx.getImageData(0, 0, dw, dh);
    };
    const styled = [];
    let sliceStart = performance.now();
    for (const [i, {appearanceLines, ...balloon}] of bubbles.entries()) {
      // Yazı tipi eşleştirme balon başına onlarca ms sürebilir. Görünen sekmede kaydırma takılmasın diye sık ara verilir;
      // gizli sekmede zamanlayıcılar saniyede bire indiği için daha seyrek.
      if (i && performance.now() - sliceStart > (globalThis.document?.hidden ? 250 : 12)) {
        await new Promise(resolve => setTimeout(resolve, 0));
        abortIfNeeded(signal);
        sliceStart = performance.now();
      }
      const pixels = crop(balloon.box, 0.06, 0.12, 128, 96);
      const colors = pixels && appearance.balloonColors(pixels.data,pixels.width,pixels.height);
      const lines = (appearanceLines || []).map(({box, text}) => ({imageData: crop(box, 0.04, 0.16, 384, 64), text}))
        .filter(line => line.imageData);
      const samples = lines.map(line => line.imageData);
      const textStyle = appearance.estimateTextStyle?.(samples);
      const inkColors = appearance.estimateInkColors?.(samples, colors?.bg);
      const match = candidates.length >= 2 && matcher.match(lines.map(line => ({...line, inkColors})), candidates);
      const mangaFont = match ? (candidates.find(font => font.family === match)?.name ?? match) : undefined;
      styled.push({...balloon, bg: colors?.bg, background:colors?.background, fg: colors?.fg, textStyle, inkColors, mangaFont});
    }
    return styled;
  }
  /** İlk parça küçük tutulur ki okuyucu ilk balonu hemen görsün; sonrakiler bağlamı korumak için sırayla çevrilir. */
  const CHUNK_PLAN=[2,4];
  /** OPUS/Chrome: görünen görselde ilk 2 balon hemen, kalanı birlikte; henüz görünmeyende ara gösterim gerekmez, toplu çeviri daha hızlıdır. */
  const planFor=(engineId,visible)=>engineId==='hybrid'?[256]:engineId==='ollama'?CHUNK_PLAN:visible?[2,6]:[6];
  function chunkRanges(n,plan=CHUNK_PLAN){const out=[];let i=0,k=0;while(i<n){const size=plan[Math.min(k++,plan.length-1)];out.push([i,Math.min(n,i+size)]);i+=size;}return out;}
  /** Balonları küçük, sıralı parçalarla çevirir. Her parça kendi istek kimliğiyle önbelleğe alınır (iptal sonrası tekrar iş yapılmaz);
   *  tam yanıt yalnızca bütün parçalar bitince döner. Hibrit, önceki konuşmaları yalnızca bağlam olarak kullanır. */

  function splitBatches(rows, maxRows = 256) {
    const batches = [];
    let start = 0, chars = 0;
    for (let i = 0; i < rows.length; i++) {
      const n = rows[i].text.length;
      if (i > start && (i-start >= maxRows || chars+n > 32000)) {
        batches.push([start,i]);
        start = i;
        chars = 0;
      }
      chars += n;
    }
    if (start < rows.length) batches.push([start, rows.length]);
    return batches;
  }
  // Kısmi sonuçlar yalnızca bu sekmede kalır. Tekrar denemede başarılı satırları
  // yeniden (özellikle ücretli sağlayıcıya) göndermeyiz.
  async function translateProgressively({request,bubbles,translator,cache,expected,signal,onPartial,plan,expand=t=>t,extra,partials,priorTranslations}){
    const ranges=chunkRanges(request.balloons.length,plan),translations=new Array(request.balloons.length).fill(null);
    const warnings=[],engines=[];let metrics=null,cacheable=true;
    for(const [a,b] of ranges){abortIfNeeded(signal);
      const hybrid=expected.id==='hybrid';
      const part=ranges.length===1?request:Contract.normalizeRequest({balloons:request.balloons.slice(a,b),glossary:request.glossary});
      const identity = await Contract.storageIdentity(expected,part);
      let r = ranges.length===1 ? null : await cache.get('tr',identity,expected.version);
      if (!r) {
        const prior = priorTranslations ?? partials?.get(identity);
        const retry = prior ? part.balloons.filter((_,i)=>!prior[i]) : part.balloons;
        const active = prior ? Contract.normalizeRequest({...part, balloons:retry}) : part;
        const merge = fresh => {
          if (!prior) return fresh;
          let j = 0;
          return prior.map(v => v || fresh[j++]);
        };
        const draft = values => {
          abortIfNeeded(signal);
          const tmp = translations.slice();
          tmp.splice(a, b-a, ...merge(values));
          const shown = expand(tmp);
          onPartial?.(bubbles.map((x,i)=>({...x,tr:shown[i],engine:'opus'})));
        };
        const input = hybrid ? {draft} : extra ? await extra(active) : undefined;
        abortIfNeeded(signal);
        r = await translator.translate(active,signal,expected,input);
        abortIfNeeded(signal);
        r = {...r, translations:merge(Contract.settle(r.translations,active))};
        if (r.skipCache || (prior && r.engine.id !== expected.id)) cacheable = false;
        if (r.translations.includes(null)) {
          cacheable = false;
          if (partials && r.engine.id === expected.id && r.translations.some(Boolean)) {
            partials.set(identity,r.translations);
            if (partials.size>40) partials.delete(partials.keys().next().value);
          }
        } else {
          partials?.delete(identity);
          if (!r.skipCache && (!prior || r.engine.id===expected.id) && ranges.length>1)
            await cache.put('tr',await Contract.storageIdentity(r.engine,part),r,r.engine.version);
        }
      }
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
      this.partials = new Map();
      this.opusPlans = new Map();
      // Anahtarlar motor, sözlük ve görsel içeriğini taşır; ayar değişince kurulan yeni işlem hattı aynı kayıtları sürdürebilir.
      this.claudeProgress = deps.paid?.progress ?? new Map();
      this.resumable = deps.paid?.pages ?? new Map();
    }
    /** Ücretli isteğin sıra ve konuşma bağlamından bağımsız kimliği. */
    paidId(engine, request) {
      return Contract.storageIdentity(engine, {balloons:[...request.balloons].sort((a,b)=>a.id<b.id?-1:1), glossary:request.glossary});
    }
    /** Ücretli modda önbellek hatası "kayıt yok" sayılmaz: kayıtlı çeviri görülemeden istek kendiliğinden gönderilmez. */
    async cachedPaid(identity, version, manual) {
      const {cache} = this.deps;
      if (!cache.read) return cache.get('tr',identity,version);
      try { return await cache.read('tr',identity,version); }
      catch {
        if (manual) return undefined;
        const message = 'Çeviri önbelleği okunamadı; ücretli Claude isteği gönderilmedi. Yeniden denemek için Geçerli sayfayı çevir düğmesini kullanın.';
        this.deps.onWarning?.(message);
        throw Error(message);
      }
    }
    /** İki görsele yayılmış cümle: ham parçalar tek cümle çevrilir (önbellekli), Türkçesi parçalara bölünür. */
    async translateJoined(texts,signal,previous,memory,contextCurrent,paidJob){const {translator,cache,settings}=this.deps;
      const request=Contract.normalizeRequest({balloons:[{id:'joined',text:Contract.prepareSource(Contract.joinSources(texts),settings.glossary)}],glossary:settings.glossary});
      const description=await translator.describe(signal);
      if(previous?.length) {
        if(description.engine.id==='claude')request.previous=previous;
        if(description.engine.id==='hybrid' && globalThis.MangaFlowHybrid.needsPrior(request))request.previous=previous.slice(-3);
      }
      const claude=description.engine.id==='claude',paidId=claude ? await this.paidId(description.engine,request) : null;
      const identity=await Contract.storageIdentity(description.engine,request);let r=claude ? await this.cachedPaid(identity,description.engine.version,paidJob?.manual) : await cache.get('tr',identity,description.engine.version);
      if(signal)abortIfNeeded(signal);
      if(!r){if(contextCurrent && !contextCurrent())throw new ClaudeMemoryChanged();
        try{r=await translator.translate(request,signal,description.engine,{memory,onStart:()=>paidJob?.start(paidId)});}
        catch(e){if((e instanceof ClaudeMemoryChanged && e.memory)||e instanceof ClaudeCredentialError)paidJob?.unsent(paidId);throw e;}
        if(signal)abortIfNeeded(signal);Contract.validate(r.translations,request);if(r.engine.id==='claude')paidJob?.settle(paidId);if(!r.skipCache)await cache.put('tr',await Contract.storageIdentity(r.engine,request),r,r.engine.version);}
      return { parts:Contract.splitTranslation(r.translations[0],texts), engine:r.engine.id };}
    async download(url, signal) {
      let data;
      try {
        const response = await fetch(url, {signal});
        if (!response.ok) throw Error('HTTP ' + response.status);
        const bytes = await Contract.readLimited(response).catch(e => { throw e.tooLarge ? new PermanentError(e.message) : e; });
        // Arka plandaki indirmeyle aynı tür yazılır; aynı görselin iki yoldan gelen kaydı aynı önbellek anahtarını alır.
        const blob = new Blob([bytes], {type: Contract.imageMime(response.headers.get('content-type'))});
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
      return data;
    }
    async identifyImage(img, signal) {
      const url=img.currentSrc||img.src;
      const source=await imageSource(img,signal);
      return imageContentKey(source,()=>this.download(url,signal));
    }
    async readImage(img, signal, timing, source, read, picture, imageState) {
      const {ocr, cache, settings} = this.deps;
      // Gruplama değişince sürüm artar; eski önbellekteki görseller bir kez yeniden gruplanır.
      const ocrCacheVersion = ocr.version + '-appearance3-rows1' + (settings.overlayFont || settings.matchTextStyle === false ? '-fixed' : '');
      // Okunabilir görselde kimlik piksel izidir (indirme yok). Başka kökenden gelen (CORS) görselde kimlik her zaman
      // indirilen baytların özetidir: adres+boyut takma adı kullanılmaz, aynı adreste baytı değişen görsel eski OCR'ı almaz.
      // read() tek indirme yapar; aynı bayt OCR önbelleğini ve balon kimliklerini yeniden kullanır.
      const key = await imageContentKey(source,read);
      abortIfNeeded(signal);
      imageState?.onContentKey?.(key);
      let bubbles = await cache.get("ocr", key, ocrCacheVersion);
      // Eski sürümün önbelleğe yazdığı boş sonuç başarı değildir; görsel yeniden okunur.
      if (!usableBubbles(bubbles)) bubbles = undefined;
      timing.ocrCacheHit = !!bubbles;
      const ocrStart = performance.now();
      if (!bubbles) {
        abortIfNeeded(signal);
        this.deps.warmup?.();
        const res = await ocr.recognize(await read(), signal);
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
        // Kullanılabilir grup yoksa önbelleğe yazılmaz; çağıran kalıcı (elle yenilenebilir) hata verir.
        if (!usableBubbles(bubbles)) {
          timing.ocrMs = performance.now() - ocrStart;
          return [];
        }
        try {
          bubbles = await sampleBalloonAppearance(picture,bubbles,signal,settings);
        } catch {
          abortIfNeeded(signal);
          this.deps.onWarning?.('Yazı görünümü okunamadı, standart yazı kullanıldı.');
        }
        abortIfNeeded(signal);
        await cache.put("ocr", key, bubbles, ocrCacheVersion);
      }
      timing.ocrMs = performance.now() - ocrStart;
      return sortReadingOrder(bubbles,this.deps.rtl);
    }
    async process(img,signal,onPartial,isVisible=()=>true,imageState=img,contextFor,paidJob) {
      abortIfNeeded(signal);
      const timing = {started:performance.now(),ocrMs:0,translationMs:0,ocrCacheHit:false,translationCacheHits:0};
      const {prepared} = this.deps;
      if (img.naturalWidth>8192 || img.naturalWidth*img.naturalHeight>pixelBudget())
        throw new PermanentError('Görsel bu cihazın güvenli bellek sınırını aşıyor.');
      const url = img.currentSrc || img.src;
      let data, bubbles = prepared?.get(imageState);
      // Boş hazır sonuç kullanılmaz; normal OCR yoluna düşer (önbellek → gerekirse yeniden okuma).
      if (bubbles && !usableBubbles(bubbles)) { prepared.delete(imageState); bubbles = undefined; }
      const read = () => data ??= this.download(url,signal);
      const loaded = bubbles ? null : await imageSource(img,signal);
      const picture = pictureSource(loaded,read);
      try {
        if (bubbles) timing.ocrCacheHit=true;
        else {
          bubbles = await this.readImage(img,signal,timing,loaded,read,picture,imageState);
          abortIfNeeded(signal);
          // Metin bulunamadı: tamamlandı sayılmaz, önbelleğe/hazır sonuca yazılmaz, çeviri isteği gönderilmez.
          if (!usableBubbles(bubbles)) {
            this.deps.onTiming?.({...timing,totalMs:performance.now()-timing.started});
            throw noTextError();
          }
          prepared?.set(imageState,bubbles);
        }
        if (this.deps.settings.translationMode !== 'claude') data=undefined;
        const edits = await this.deps.corrections?.load(bubbles).catch(() => {
          this.deps.onWarning?.('Kayıtlı düzeltmeler okunamadı.');
          return new Map();
        }) || new Map();
        abortIfNeeded(signal);
        // İmza ve site adresi balonları çevrilmez, özgün hâliyle kalır; ücretli isteğe de girmez.
        const creditRows = Contract.creditFlags(bubbles.map(b=>b.text));
        const credits = new Set(bubbles.filter((b,i)=>creditRows[i] && !edits.has(b.id)).map(b=>b.id));
        const saved = b => edits.has(b.id) ? {...b, tr:edits.get(b.id), issue:null, edited:true} : credits.has(b.id) ? {...b, tr:null, issue:null, credit:true} : b;
        // Elle düzeltilen balon da listede kalır: çıkarılsaydı sayfanın kimliği değişir, ücreti ödenmiş çeviri bulunamaz ve sayfa yeniden gönderilirdi.
        const groups = Contract.continuationGroups(bubbles).map(g=>g.filter(i=>!creditRows[i])).filter(g=>g.length);
        if (groups.every(g=>g.every(i=>edits.has(bubbles[i].id)))) {
          this.deps.onTiming?.({...timing,totalMs:performance.now()-timing.started});
          return bubbles.map(saved);
        }
        const final = await this.translateGroups({bubbles,groups,timing,picture,signal,
          onPartial:onPartial ? rows=>onPartial(rows.map(saved)) : null,isVisible,contextFor,paidJob});
        const result = final.map(saved);
        abortIfNeeded(signal);
        this.deps.onResult?.(img,result);
        this.deps.onTiming?.({...timing,totalMs:performance.now()-timing.started});
        return result;
      } finally {
        picture.close();
      }
    }
    async translateGroups({bubbles,groups,timing,picture,signal,onPartial,isVisible,contextFor,paidJob}) {
      const {settings,cache,translator} = this.deps;
      const rows = groups.map(g=>({
        id:bubbles[g[0]].id,
        text:Contract.prepareSource(Contract.joinSources(g.map(i=>bubbles[i].text)),settings.glossary)
      }));
      const description = await translator.describe(signal);
      abortIfNeeded(signal);
      for (const warning of description.warnings||[]) this.deps.onWarning?.(warning);
      const expected = description.engine;
      const claude = expected.id==='claude', hybrid = expected.id==='hybrid';
      const pageIdentity = claude ? await Contract.hashIdentity(JSON.stringify({
        engine:expected, image:bubbles.map(b=>b.id), rows,
        glossary:Object.entries(settings.glossary||{}).sort(([a],[b])=>a.localeCompare(b))
      })) : null;
      abortIfNeeded(signal);
      const replayKey=paidJob ? pageIdentity : null;
      const recovered = replayKey && this.resumable.get(replayKey);
      if (recovered && (!paidJob.manual || !(recovered.partial || recovered.fallback))) {
        const consume=recovered.partial ? () => this.resumable.delete(replayKey) : undefined;
        paidJob.onResume(consume,recovered.epoch===paidJob.contextEpoch());
        timing.engine = expected;
        timing.translationCacheHits = recovered.rows.filter(b=>b.tr).length;
        return recovered.rows.map(b=>({...b}));
      }
      let progress = this.claudeProgress.get(pageIdentity);
      const resuming = progress?.deferred && !paidJob?.manual;
      let mixedContext = false;
      const out = bubbles.map(b=>({...b,tr:null}));
      let hybridPrevious = [];
      const precedingBatches = [];
      let batchesEpoch = paidJob?.contextEpoch();
      const trStart = performance.now();
      // Claude görüntü parçalarının toplam boyutunu da sınırla.
      for (const [start,end] of splitBatches(rows,claude ? 32 : 256)) {
        abortIfNeeded(signal);
        const base = Contract.normalizeRequest({balloons:rows.slice(start,end),glossary:settings.glossary});
        const batch = groups.slice(start,end);
        const expand = translations => {
          const tr = out.map(b=>b.tr);
          batch.forEach((g,k)=>{
            if (translations[k]==null) return;
            const parts=g.length>1 ? Contract.splitTranslation(translations[k],g.map(i=>bubbles[i].text)) : [translations[k]];
            g.forEach((i,j)=>tr[i]=parts[j]);
          });
          return tr;
        };
        const paidId = claude ? await this.paidId(expected,base) : null;
        const savedBatch = progress?.batches.get(start);
        let request, response, memoryOverride, requestedMemory, contextEpoch, responseIdentity;
        let cropsPromise;
        while (!response) {
          const liveSettings = this.deps.settings;
          const memory = memoryOverride || Contract.memoryOptions(liveSettings);
          const epoch = paidJob?.contextEpoch();
          if (batchesEpoch !== epoch || !memory.chapterMemory) precedingBatches.length=0;
          batchesEpoch=epoch;
          contextEpoch=epoch;
          requestedMemory=memory;
          request = {...base};
          if (claude && memory.chapterMemory) {
            const previous = contextFor ? await contextFor(bubbles,memory.memoryDepth) : [];
            const dialogue = Contract.dialogue([...previous,...precedingBatches],memory.memoryDepth);
            if (dialogue.length) request.previous=dialogue;
          } else if (hybrid && contextFor && globalThis.MangaFlowHybrid.needsPrior(request)) {
            if (!start) hybridPrevious = await contextFor(bubbles,3);
            if (hybridPrevious.length) request.previous=Contract.dialogue(hybridPrevious,3);
          }
          const identity=await Contract.storageIdentity(expected,request);
          abortIfNeeded(signal);
          const cached=claude ? await this.cachedPaid(identity,expected.version,paidJob?.manual) : await cache.get('tr',identity,expected.version);
          abortIfNeeded(signal);
          if (claude && (liveSettings!==this.deps.settings || contextEpoch!==paidJob?.contextEpoch())) {
            memoryOverride=undefined;
            continue;
          }
          response=cached || (resuming || savedBatch?.translations.every(Boolean) ? savedBatch : null);
          if (response) {
            responseIdentity=cached ? identity : savedBatch.contextIdentity;
            if (responseIdentity!==identity) mixedContext=true;
            timing.translationCacheHits+=batch.reduce((n,g)=>n+g.length,0);
            break;
          }
          const extra = claude ? async active => {
            const ids = new Set(active.balloons.map(b=>b.id));
            const needed = batch.filter(g=>ids.has(bubbles[g[0]].id));
            const crops=await (cropsPromise ??= balloonCrops(picture,bubbles,needed,signal).catch(()=>{
              abortIfNeeded(signal);
              this.deps.onWarning?.('Kırpıntı hazırlanamadı, Claude yalnızca metni kullanacak.');
              return {};
            }));
            if (liveSettings!==this.deps.settings || contextEpoch!==paidJob?.contextEpoch()) throw new ClaudeMemoryChanged();
            return {crops,memory,onStart:()=>paidJob?.start(paidId)};
          } : undefined;
          let job;
          try {
            // Yeniden denemede ilk parçalama düzenini koru. Önbellek parçaları bu sınırlara bağlı.
            let plan = claude ? [256] : planFor(expected.id,isVisible());
            if (expected.id === 'opus') {
              plan = this.opusPlans.get(identity) ?? plan;
              this.opusPlans.set(identity, plan);
              if (this.opusPlans.size > 40) this.opusPlans.delete(this.opusPlans.keys().next().value);
            }
            job = await translateProgressively({request,bubbles,translator,cache,expected,signal,expand,extra,
              partials:claude ? undefined : this.partials,priorTranslations:savedBatch?.translations,
              plan,
              onPartial:onPartial ? result=>{
                abortIfNeeded(signal);
                timing.firstPartialMs ??= performance.now()-timing.started;
                onPartial(result);
              } : null});
          } catch (e) {
            if (e instanceof ClaudeDeferred && progress) progress.deferred=true;
            // Servis çalışanı bu iki durumda isteği göndermemiş ya da sunucu anahtarı ücretsiz reddetmiştir.
            if ((e instanceof ClaudeMemoryChanged && e.memory) || e instanceof ClaudeCredentialError) paidJob?.unsent(paidId);
            if (e instanceof ClaudeHeld && savedBatch) {
              // Yarım kalan sayfanın gelen satırları gösterilir; eksikleri yalnızca elle istenir.
              response=savedBatch;
              responseIdentity=savedBatch.contextIdentity;
              if (responseIdentity!==identity) mixedContext=true;
              break;
            }
            if (!(e instanceof ClaudeMemoryChanged)) throw e;
            abortIfNeeded(signal);
            memoryOverride=e.memory;
            continue;
          }
          abortIfNeeded(signal);
          response=job.full;
          if (claude && response.engine.id===expected.id && !response.translations.includes(null)) paidJob?.settle(paidId);
          if (job.complete) this.opusPlans.delete(identity);
          responseIdentity=!savedBatch || savedBatch.contextIdentity===identity ? identity : null;
          if (!responseIdentity) mixedContext=true;
          if (job.complete && responseIdentity && !response.translations.includes(null)) {
            const actual=await Contract.storageIdentity(response.engine,request);
            await cache.put('tr',actual,response,response.engine.version);
          }
          timing.providerMetrics=response.metrics;
        }
        if (claude && response.engine.id===expected.id && response.engine.model===expected.model &&
            response.engine.version===expected.version && response.translations.some(Boolean)) {
          if (!progress) {
            progress = {batches:new Map(),deferred:false};
            this.claudeProgress.set(pageIdentity,progress);
            if (this.claudeProgress.size>40) this.claudeProgress.delete(this.claudeProgress.keys().next().value);
          }
          progress.batches.set(start,{...response,contextIdentity:responseIdentity});
        }
        for (const warning of response.warnings||[]) this.deps.onWarning?.(warning);
        const dictionary=Contract.protectedGlossary(request),expanded=expand(response.translations);
        batch.forEach((g,k)=>{
          const tr=response.translations[k], input=request.balloons[k];
          const found=Contract.issue(tr,input,dictionary);
          for (const i of g) out[i]={...bubbles[i],tr:expanded[i],issue:found?.message||null,engine:response.engine.id};
          if (!tr || found) return;
          if (hybrid) hybridPrevious.push({en:input.text,tr});
          else if (claude && requestedMemory.chapterMemory && contextEpoch===paidJob?.contextEpoch()) precedingBatches.push({en:input.text,tr});
        });
        hybridPrevious=hybridPrevious.slice(-3);
        timing.engine=response.engine;
        if (end<rows.length) onPartial?.(out.slice());
      }
      const incomplete=groups.some(group=>group.some(i=>!out[i].tr));
      if (progress) progress.deferred=false;
      if (claude && !incomplete) this.claudeProgress.delete(pageIdentity);
      // Tamamlanan sayfa bu sekmede saklanır: sanal okuyucuda görsel geri gelince bağlam farklı diye yeniden ücretlenmez.
      if (replayKey && (paidJob.detached() || !incomplete)) {
        this.resumable.set(replayKey,{rows:out.map(b=>({...b})),epoch:paidJob.startedEpoch() ?? paidJob.contextEpoch(),
          partial:incomplete,fallback:out.some(b=>b.tr && b.engine!==expected.id)});
        if (this.resumable.size>200) this.resumable.delete(this.resumable.keys().next().value);
      }
      timing.translationMs=performance.now()-trStart;
      return out;
    }
  }
  const MAX_ATTEMPTS = 3;
  const MAX_ERRORS = 20;
  // held: sonucu alınamamış ücretli istekler. Bölüm, ayar ve genel aç/kapat değişince de korunur; sayfa yenilenince boşalır.
  function startPage(onDeactivate, held) {
    const session = new AbortController();
    let settings = { ...DEFAULT_SETTINGS };
    const cache = new RemoteCache(undefined, error => {
      console.warn('Manga Çeviri önbelleği:', error?.message || error);
      onWarning('Çeviri önbelleğine ulaşılamadı. Sonuçlar kaydedilmeyebilir.');
    });
    void removeSiteCache().catch(() => {});
    const corrections = new Corrections(chrome.storage.local,hash53(location.origin));
    const overlay = new OverlayRenderer({onEdit(img,bubble,index,value) {
      // Çizilen balon listesi süzülmüş olabilir; satır sıra numarasıyla değil kimlikle bulunur.
      const row=results.get(img)?.find((r)=>r.id===bubble.id);
      if (row && row.id===bubble.id) Object.assign(row,{edited:true,tr:value,issue:null});
      void corrections.write(bubble,value).catch(()=>onWarning('Elle yapılan düzeltme kaydedilemedi.'));
    },onWarning:message=>onWarning(message)});
    const ocr = new RealOcr();
    let credentialRevision = 0, credentialWarning;
    const makeTranslator = () => {
      const provider = new RealTranslator(settings);
      provider.credentialRevision = () => credentialRevision;
      return provider;
    };
    let translator = makeTranslator();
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
      if (parts.some(b=>b.edited||b.credit)) return;
      const memoryOptions=Contract.memoryOptions(settings);
      const previous=usingMemory()?memory.collect(ordered(),prevImg,settings.translationMode==='hybrid'?3:memoryOptions.memoryDepth):[];
      // Claude'da birleşik cümle de ücretlidir: ayar ya da bağlam değişti diye aynı cümle yeniden gönderilmez.
      const claude=settings.translationMode==='claude';
      const sig=claude ? 'claude:'+hash53(JSON.stringify([texts,settings.claudeModel,settings.glossary])) : generation+':'+hash53(JSON.stringify([texts,previous]));
      let tr=stitchCache.get(sig);
      if(!tr){if(stitching.has(sig))return;stitching.add(sig);const gen=generation;
        const contextCurrent=()=>gen===generation && epoch===memory.epoch && (settings.translationMode!=='claude' || memoryOptions.memoryDepth===settings.memoryDepth);
        try{tr=await pipeline.translateJoined(texts,session.signal,previous,memoryOptions,contextCurrent,paidLedger(manualTarget(prevImg)||manualTarget(img)));}catch(e){if(!(e instanceof ClaudeMemoryChanged) && !session.signal.aborted && contextCurrent())onWarning("Sayfalar arası cümle birleştirilemedi.");return;}finally{stitching.delete(sig);}
        if(claude||contextCurrent()){stitchCache.set(sig,tr);if(stitchCache.size>500)stitchCache.delete(stitchCache.keys().next().value);}
        if(!contextCurrent())return;}
      const byId=new Map(parts.map((b,i)=>[b.id,tr.parts[i]]));
      for(const [im,list] of [[prevImg,results.get(prevImg)],[img,results.get(img)]]){if(!list)continue;const next=list.map(b=>!b.edited && byId.has(b.id)?{...b,tr:byId.get(b.id),engine:tr.engine,issue:null}:b);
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
    let paid = {progress:new Map(), pages:new Map()};
    const makePipeline=()=>new Pipeline({ ocr, translator, cache, corrections, warmup, paid, prepared: isGemma() && settings.quickPreview ? prepared : undefined, rtl: settings.readingDirection === "rtl", onTiming, settings, onResult, onWarning });
    let pipeline = makePipeline();
    // Hızlı ön çeviri: OCR + Chrome çevirisi kendi kuyruğunda; bitince aynı görsel TranslateGemma kuyruğuna girer (OCR önbellekten gelir).
    let previewTranslator=null,previewPipeline=null,previews=new WeakMap();
    function resetPreview(){previewQueue.cancelAll({includeRunning:true});previewTranslator?.local?.destroy();previewTranslator=previewPipeline=null;previews=new WeakMap();
      if(isGemma()&&settings.quickPreview&&globalThis.MangaFlowChrome){previewTranslator=new PreviewTranslator(settings);previewPipeline=new Pipeline({ocr,translator:previewTranslator,cache,corrections,prepared,rtl:settings.readingDirection==='rtl',settings});}}
    /** TranslateGemma'dan henüz gelmeyen (veya kullanılamayan) balonlarda ön çeviri kalır. */
    function withPreview(img,list){const byId=new Map((previews.get(img)||[]).map(b=>[b.id,b]));return list.map(b=>{const p=b.tr==null&&!b.credit?byId.get(b.id):null;return p?.tr?{...b,tr:p.tr,issue:p.issue}:b;});}
    let engineState='Motorlar ilk görselde yüklenir';
    // Motor durumu yalnızca pencere açıkken (getStatus) sorulur; boştaki sekmeler motoru uyandırmaz.
    function pollEngineState(){if(!warmed)return;chrome.runtime.sendMessage({type:'engine',op:'state'}).then(r=>{engineState=r?.result||r?.error||'Motor yanıt vermiyor';}).catch(e=>engineState=e.message);}
    const errors = [];
    const attempts = /* @__PURE__ */ new Map();
    let manualRun = null;
    // Tek seferlik komut yalnızca o anda DOM'da bulunan resim ve kaynak çifti içindir.
    const manualTarget = img => manualRun?.get(img) === (img.currentSrc || img.src) && !!manualRun;
    const permitted = img => settings.autoTranslate || manualTarget(img);
    let partialElements = new WeakSet();
    let completedElements = new WeakSet();
    const retryAfter = new Map();
    let clearing = false;
    let generation = 0;
    const permanentKeys = new Set(), pausedKeys = new Set(), credentialKeys = new Set(), noTextKeys = new Set();
    const paidJobs = new Set();
    const blocked = key => permanentKeys.has(key) || credentialKeys.has(key) || (settings.translationMode==='claude' && pausedKeys.has(key));
    // Görsel sunucusu izni eksik olduğu için okunamayan görsellerin sunucuları.
    const deniedOrigins = new Map();
    let manualSent = new Set();
    /** Ücretli istek defteri: istek gönderilmeden yazılır, tam sonuç gelince silinir. Elle verilen komut her isteği bir kez açar. */
    function paidLedger(manual) {
      const prior = new Set();
      return {
        manual,
        start(id) {
          const allowed = manual && !manualSent.has(id);
          if (held.has(id) && !allowed) throw new ClaudeHeld();
          if (manual) manualSent.add(id);
          if (held.has(id)) prior.add(id);
          held.add(id);
        },
        unsent(id) { manualSent.delete(id); if (!prior.has(id)) held.delete(id); },
        settle(id) { held.delete(id); }
      };
    }
    function clearCredentialBlocks() {
      credentialKeys.clear();
      credentialWarning = undefined;
    }
    const queue = new TaskQueue(1, (key, err) => {
      if (err instanceof PermanentError) permanentKeys.add(key);
      if (err.code==='no-text') noTextKeys.add(key);
      const origin = /erişim izni gerekli: (https?:\/\/[^\s/]+)/.exec(err?.message || '')?.[1];
      if (origin) deniedOrigins.set(key, origin);
      pushError(key, err);
    });
    const previewQueue = new TaskQueue(2, (key, err) => {
      if (err.code==='no-text') {
        noTextKeys.add(key);
        permanentKeys.add(key);
        pushError(key,err);
      } else if (err instanceof PermanentError && /^Hızlı ön çeviri/.test(err.message)) onWarning(err.message);
    });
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
    // Claude modunda yalnızca gönderilen isteği değiştiren ayarlar sayfayı baştan çevirir. OPUS izni, okuma yönü ve öteki motorların
    // ayarları sonraki görsellerde geçerli olur; süren ücretli istek bunlar için iptal edilmez, tamamlanan sayfa yeniden ücretlenmez.
    const translationKey = s => {
      const o = Contract.options(s);
      return JSON.stringify(o.translationMode==='claude' ? [o.translationMode,o.claudeModel,o.glossary] : [o,s.readingDirection]);
    };
    /** keepPaid: süren ücretli istek bitirilir; sonucu saklanır ve görsele dönülünce ücretsiz gösterilir. */
    function applySettings(next, keepPaid) {
      const prevTranslation=translationKey(settings);
      const prevMock = settings.debugMock;
      const wasFallback=settings.allowOpusFallback;
      const wasAuto=settings.autoTranslate, wasMemory=usingMemory();
      baseSettings = sanitizeSettings(next);
      settings = {...baseSettings, glossary: Memory.merge(baseSettings.glossary, seriesTerms)};
      if (wasMemory !== usingMemory()) memory.clear();
      if (!wasAuto && settings.autoTranslate) manualRun=null;
      if(wasAuto&&!settings.autoTranslate){manualRun=null;generation++;queue.cancelAll({includeRunning:true,keep:paidJobs});previewQueue.cancelAll({includeRunning:true});}
      // Ön çeviri açıkken TranslateGemma görselleri tek tek bitirir; görünen görsel sırayı paylaşmaz.
      queue.setConcurrency(isGemma()&&settings.quickPreview?1:concurrencyFor(settings.profile));
      overlay.setShowOriginal(settings.showOriginal);
      overlay.setFontScale(settings.fontScale);
      overlay.setMatchTextStyle(settings.matchTextStyle);
      overlay.setMatchTextColor(settings.matchTextColor);
      overlay.setOverlayFont(settings.overlayFont);
      // Bu ayarlar mevcut çevirileri yenilemeden sonraki motor isteğine ulaşır.
      for (const stage of [pipeline,previewPipeline]) {
        if (stage) Object.assign(stage.deps, {settings, rtl:settings.readingDirection==='rtl'});
      }
      if (settings.debugMock !== prevMock || translationKey(settings)!==prevTranslation || generation === 0) {
        if (generation > 0) manualRun=null;
        generation++;queue.cancelAll({includeRunning:true,keep:keepPaid ? paidJobs : undefined});
        memory.clear();
        clearStitches();
        translator.local?.destroy();translator = makeTranslator();
        warmed = false;
        prepared = new WeakMap();
        pipeline = makePipeline();
        warnings.length=0;resetPreview();
        completedElements = new WeakSet();
        partialElements = new WeakSet();
        attempts.clear();
        retryAfter.clear();
        permanentKeys.clear(); pausedKeys.clear(); noTextKeys.clear();
        clearCredentialBlocks();
        errors.length = 0;
        hybridStats=null;
        lastEngine = 'Henüz çeviri yapılmadı';
        overlay.clear();
        if (settings.autoTranslate || manualRun) feedQueue();
      } else {
        translator.settings = settings;
        if (settings.translationMode==='claude' && settings.allowOpusFallback && !wasFallback) {
          // İzin verilince bekleyen sayfalar OPUS'la tamamlanabilir. Gönderilmiş ücretli istekleri "held" yine tutar.
          permanentKeys.clear();
          clearCredentialBlocks();
          feedQueue();
        } else if (!wasAuto && settings.autoTranslate) feedQueue();
      }
    }
    // Claude'un birleştirdiği cümleler ücretlidir; bölüm ya da ayar değişince silinmez.
    function clearStitches() {
      for (const sig of [...stitchCache.keys()]) if (!sig.startsWith('claude:')) stitchCache.delete(sig);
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
        if (state.key === key && inChapter(img) && state.src === (img.currentSrc || img.src) && img.isConnected && permitted(img)) images.push(img);
      }
      return images;
    }
    function verifyReload(img,state) {
      if (!state.contentKey) {
        if (queue.has(state.key) || previewQueue.has(state.key)) state.reloadPending=true;
        return;
      }
      state.reloadPending=false;
      state.reloadController?.abort();
      const controller=new AbortController(), gen=generation;
      state.reloadController=controller;
      const signal=AbortSignal.any([session.signal,controller.signal]);
      const check=pipeline.identifyImage(img,signal).then(key=>{
        if (signal.aborted || gen!==generation || watcher.states.get(img)!==state || key===state.contentKey) return;
        // İçerik gerçekten değişti: yer tutucunun "yazı yok" ya da hata kaydı yeni görseli durdurmaz.
        noTextKeys.delete(state.key);
        permanentKeys.delete(state.key);
        watcher.drop(img);
        watcher.consider(img);
      }).catch(()=>{}).finally(()=>{
        if (state.reloadCheck!==check) return;
        state.reloadController=state.reloadCheck=undefined;
        feedQueue();
      });
      state.reloadCheck=check;
    }
    function schedule(img, prio) {
      const state = watcher.states.get(img);
      if (changingSeries || clearing || !state || state.reloadCheck || !permitted(img) || !inChapter(img) || completedElements.has(img) || state.src !== (img.currentSrc || img.src)) return;
      const key = state.key;
      if (blocked(key) || retryAfter.get(key) > Date.now()) return;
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
            if (gen !== generation || signal.aborted || sourceState.reloadCheck) return;
            for (const target of matchingImages(key)) {
              if (!completedElements.has(target)) overlay.render(target, partial);
            }
          }, () => true, sourceState);
          while (sourceState.reloadCheck) await sourceState.reloadCheck;
          if (gen !== generation || signal.aborted || watcher.states.get(source)!==sourceState) return;
          for (const target of matchingImages(key)) {
            if (completedElements.has(target)) continue;
            previews.set(target, result);
            overlay.render(target, result);
          }
        }).then(res => {
          if (gen !== generation || noTextKeys.has(key) || (res !== "done" && res !== "error")) return;
          const targets = matchingImages(key).filter(target => !completedElements.has(target));
          if (sourceState && !targets.some(target=>watcher.states.get(target)===sourceState)) return;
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
      if (manualTarget(img)) pausedKeys.delete(key);
      let sent = false;
      void queue.enqueue(key, prio, async signal => {
        const target = matchingImages(key).find(element => !completedElements.has(element));
        if (!target || gen !== generation || signal.aborted) return;
        const imageState = watcher.states.get(target);
        let job = usingMemory() ? memory.begin(target) : null;
        const contextFor = (bubbles,depth) => {
          if (!usingMemory()) return [];
          if (job?.epoch!==memory.epoch) {
            job?.finish();
            job=memory.begin(target);
          }
          const ids=bubbles.map(b=>b.id);
          return settings.translationMode==='hybrid' ? memory.collect(ordered(),target,3,false,ids) :
            memory.before(ordered,target,depth,ids,signal,job.epoch);
        };
        let consumeResume, paidEpoch, resumedMemory = true;
        const manual = manualTarget(target), ledger = paidLedger(manual);
        const paidJob = {
          manual,
          start: id => {
            if (imageState.reloadCheck || gen!==generation) throw new ClaudeDeferred();
            if (!paidJob.manual && (watcher.states.get(target)!==imageState ||
                !matchingImages(key).some(element=>watcher.states.get(element).prio!==null))) throw new ClaudeDeferred();
            ledger.start(id);
            sent = true;
            paidEpoch ??= memory.epoch;
            paidJobs.add(key);
          },
          unsent: ledger.unsent,
          settle: ledger.settle,
          detached: () => !!paidEpoch && watcher.states.get(target)!==imageState,
          contextEpoch: () => memory.epoch,
          startedEpoch: () => paidEpoch,
          onResume: (consume, allowMemory) => { consumeResume=consume; resumedMemory=allowMemory; }
        };
        try {
          const result = await stage.process(target, signal, partial => {
            if (gen !== generation || signal.aborted || paidJob.detached() || imageState.reloadCheck) return;
            for (const element of matchingImages(key)) {
              if (!completedElements.has(element)) overlay.render(element, withPreview(element, partial));
            }
          }, () => matchingImages(key).some(element => watcher.states.get(element).prio === 0), imageState, contextFor, paidJob);
          while (imageState.reloadCheck) await imageState.reloadCheck;
          if (gen !== generation || signal.aborted || watcher.states.get(target)!==imageState) return;
          let rendered = false;
          for (const element of matchingImages(key)) {
            if (completedElements.has(element)) continue;
            rendered = true;
            const shown = withPreview(element, result);
            overlay.render(element, shown);
            if (result.some(b=>!b.credit && !b.tr?.trim())) {
              // Ücretli mod dahil, kullanıcı istemeden kısmi sonuçları yeniden gönderme.
              partialElements.add(element);
              permanentKeys.add(key);
              results.set(element,shown);
              onWarning('Bazı balonlar çevrilemedi. Eksikleri denemek için Geçerli sayfayı çevir düğmesini kullanın.');
              continue;
            }
            partialElements.delete(element);
            completedElements.add(element);
            results.set(element, shown);
            if (job && usingMemory() && resumedMemory && (!paidEpoch || paidEpoch===memory.epoch))
              memory.record(element, result, job.epoch);
            prepared.delete(watcher.states.get(element));
            previews.delete(element);
            stitchAround(element);
          }
          if (rendered) consumeResume?.();
          attempts.delete(key);
          retryAfter.delete(key);
        } catch (error) {
          if (error instanceof ClaudeDeferred) return;
          if (error instanceof ClaudeHeld) {
            if (!signal.aborted && gen===generation) {
              permanentKeys.add(key);
              onWarning(CLAUDE_RETRY);
            }
            return;
          }
          if (!(error instanceof ClaudeCredentialError)) throw error;
          if (!signal.aborted && gen===generation && !error.stale && error.revision===credentialRevision) {
            credentialKeys.add(key);
            credentialWarning=error.message;
          }
        } finally {
          paidJobs.delete(key);
          job?.finish();
        }
      }).then(res => {
        if (res !== "error" || gen !== generation || noTextKeys.has(key)) return;
        const n = (attempts.get(key) ?? 0) + 1;
        attempts.set(key, n);
        // Claude her denemede ücret alabilir: gönderilmiş istek hata sonrası kendiliğinden yenilenmez.
        // İstek gönderilmeden oluşan geçici hata (motor meşgul, önbellek kapalı) ücretsizdir ve öteki motorlardaki gibi yeniden denenir.
        if (sent || permanentKeys.has(key) || n >= MAX_ATTEMPTS) {
          permanentKeys.add(key);
          retryAfter.delete(key);
          if (settings.translationMode === 'claude') onWarning(CLAUDE_RETRY);
          return;
        }
        retryAfter.set(key, Date.now() + 1000 * 2 ** n);
      });
    }
    function updatePriority(key) {
      if (!queue.has(key) && !previewQueue.has(key)) return;
      let priority = Infinity;
      for (const [img, state] of watcher.states) {
        if (!permitted(img) || state.key !== key || completedElements.has(img)) continue;
        if (state.prio !== null) priority = Math.min(priority, state.prio);
        else if (manualTarget(img)) priority = Math.min(priority, 2);
      }
      for (const jobs of [queue, previewQueue]) {
        if (priority === Infinity && !(jobs===queue && paidJobs.has(key))) jobs.cancel(key);
        else jobs.reprioritize(key, priority);
      }
    }
    const watcher = new ImageWatcher({
      ignore: img => !!img.closest(`#${HOST_ID}`),
      onTrack: (state,img) => {
        chapterOf.set(state,scope.chapter);
        state.onContentKey=key=>{
          if (watcher.states.get(img)!==state) return;
          state.contentKey=key;
          if (state.reloadPending) verifyReload(img,state);
        };
      },
      onReload: verifyReload,
      onChange: (img, prio) => {
        const {key} = watcher.states.get(img);
        if (queue.has(key) || previewQueue.has(key)) updatePriority(key);
        else if ((prio !== null && settings.autoTranslate)||manualTarget(img)) schedule(img, prio ?? 2);
      },
      onRemove: (img, key) => {
        completedElements.delete(img);
        partialElements.delete(img);
        results.delete(img);
        memory.remove(img);
        previews.delete(img);
        updatePriority(key);
        if (!matchingImages(key).length) {
          if (!noTextKeys.has(key)) permanentKeys.delete(key);
          attempts.delete(key);
          retryAfter.delete(key);
        }
        overlay.remove(img);
      }
    });
    // Kaydırma ve takip parametreleri bölüm kimliğini değiştirmez.
    function newChapter() {
      translator.hybrid?.clear();
      manualRun=null;warnings.length=0;
      // Claude her istekte ücret alır: başarısız/yarım isteği "held" defteri bölüm değişince de tutar, yoksa önceki
      // bölüme dönünce sayfa kendiliğinden yeniden ücretlenir. Önbelleği temizlenen sayfalar da elle çeviriyi bekler.
      permanentKeys.clear();
      if (settings.translationMode !== 'claude') pausedKeys.clear();
      noTextKeys.clear();
      clearCredentialBlocks();
      attempts.clear();
      retryAfter.clear();
      errors.length = 0;
    }
    let navTimers=[];
    async function readSeries() {
      const key = scope.series, revision = ++scopeRevision;
      changingSeries = true;
      let dict = {};
      let failed = false;
      try {
        if (key) dict = Contract.glossary((await chrome.storage.local.get(key))[key]);
      } catch { failed = true; }
      if (revision !== scopeRevision || session.signal.aborted) return;
      seriesTerms = dict;
      changingSeries = false;
      applySettings(baseSettings, true);
      // applySettings uyarı listesini boşaltabilir; uyarı ondan sonra yazılır.
      if (failed) onWarning('Seri sözlüğü okunamadı.');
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
        try { applySettings(changes[KEY].newValue || {}); }
        catch { applySettings({autoTranslate:false}); onWarning("Geçersiz ayarlar nedeniyle çeviri duraklatıldı."); }
      }
      // Anahtarın kendisi bu sekmeye hiç gelmez; kayıt ve silme yalnızca zaman damgasıyla ya da eski sürümden taşınırken bildirilir.
      if (changes[CLAUDE_KEY] || changes[CLAUDE_KEY_VERIFIED]) {
        credentialRevision++;
        clearCredentialBlocks();
        if (settings.translationMode==='claude') feedQueue();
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
        // Adres güncellenmeden önce eklenen yeni bölüm görselleri eski bölüm damgasını almıştı; onlar da yeni bölüme geçer.
        for (const [img, state] of watcher.states)
          if (img.isConnected && Memory.joinsNewChapter(img.getBoundingClientRect(), completedElements.has(img))) chapterOf.set(state, scope.chapter);
        memory.clear();
        clearStitches();
        newChapter();
        if (seriesChanged || usingMemory()) {
          generation++;
          // Gönderilmiş ücretli istek bitirilir: sonucu saklanır, bu bölüme dönülünce ücretsiz gösterilir.
          queue.cancelAll({includeRunning:true,keep:paidJobs});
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
        if (!inChapter(img) || (!manualTarget(img) && (!settings.autoTranslate || prio === null)) || completedElements.has(img) || blocked(key)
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
      let total = 0, done = 0, failed = 0, partial = 0;
      for (const [img, state] of watcher.states) {
        if (!inChapter(img)) continue;
        total++;
        if (completedElements.has(img)) done++;
        else if (partialElements.has(img)) partial++;
        else if (blocked(state.key) && !pausedKeys.has(state.key)) failed++;
      }
      return {
        active: true,
        total,
        queued: queue.pendingCount + previewQueue.pendingCount,
        running: queue.runningCount + previewQueue.runningCount,
        done,
        failed, partial,
        ocrEngine: ocr.id,
        translator: translator.id,
        engineState,
        timings: [...timings],
        warnings:credentialWarning ? [...warnings,credentialWarning] : [...warnings],lastEngine,hybridStats,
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
            manualRun = new WeakMap();
            manualSent = new Set();
            for (const img of document.querySelectorAll('img')) {
              const src=img.currentSrc || img.src;
              if (src && !img.closest('#'+HOST_ID)) manualRun.set(img,src);
            }
            permanentKeys.clear(); noTextKeys.clear();
            if (settings.translationMode !== 'claude') pausedKeys.clear();
            // Komut yalnızca bu bölümün görsellerini açar; başka bölümün bekleyen sayfası beklemeyi sürdürür.
            else for (const [img, state] of watcher.states) if (inChapter(img) && manualTarget(img)) pausedKeys.delete(state.key);
            clearCredentialBlocks();
            attempts.clear();
            retryAfter.clear();
            errors.length = 0;
            // Sayfa sınırında birleştirilemeyen ücretli cümleler de elle yeniden istenir; birleşmiş olanlar bellekten gelir.
            if (settings.translationMode === 'claude') for (const img of ordered()) if (completedElements.has(img)) stitchAround(img);
            feedQueue();
            reply({ ok: true, status: status() });
            break;
          // Menüde görsel sunucusu izni verilince: yalnızca bu sunuculardan okunamayan görseller yeniden denenir.
          case "mt:retry-image-origins": {
            if (!Array.isArray(msg.origins) || !msg.origins.every(o => typeof o === 'string')) throw Error('Geçersiz görsel sunucusu listesi.');
            const origins = new Set(msg.origins), reopened = new Set();
            for (const [key, origin] of [...deniedOrigins]) {
              if (!origins.has(origin)) continue;
              for (const list of [deniedOrigins, permanentKeys, attempts, retryAfter]) list.delete(key);
              reopened.add(key);
            }
            // Otomatik çeviri kapalıyken kuyruk yalnızca elle istenen görselleri alır; bu düğme de o görseller için elle istektir.
            if (!settings.autoTranslate) for (const [img, state] of watcher.states)
              if (reopened.has(state.key) && inChapter(img)) (manualRun ??= new WeakMap()).set(img, img.currentSrc || img.src);
            for (let i = errors.length - 1; i >= 0; i--)
              if ([...origins].some(origin => errors[i].message.endsWith('erişim izni gerekli: ' + origin))) errors.splice(i, 1);
            feedQueue();
            reply({ ok: true, status: status() });
            break;
          }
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
            reply({ok:true, pairs:usingMemory() ? memory.collect(ordered(),memory.last,settings.translationMode==='hybrid'?3:settings.memoryDepth,true) : []});
            break;
          case "clearChapter":
            translator.hybrid?.clear();
            memory.clear();
            clearStitches();
            reply({ok:true});
            break;
          case "clearCorrections":
            void corrections.clear().then(()=>{
              reply({ok:true,status:status()});
            }).catch(e=>reply({ok:false,error:e.message}));
            return true;
          case "clearCache":
            translator.hybrid?.clear();
            memory.clear();
            clearing = true;
            generation++;
            manualRun = null;
            queue.cancelAll({includeRunning: true});
            prepared = new WeakMap();
            paid = {progress:new Map(), pages:new Map()};
            pipeline = makePipeline();
            resetPreview();
            void Promise.all([cache.clear(),chrome.runtime.sendMessage({type:'clearEngineCache'}).then(r=>{
              if(!r?.ok) throw Error(r?.error || 'Motor önbelleği temizlenemedi.');
            })]).then(() => {
              attempts.clear();
              if (settings.translationMode !== 'claude') { permanentKeys.clear(); pausedKeys.clear(); noTextKeys.clear(); }
              retryAfter.clear();
              stitchCache.clear();
              errors.length = 0;
              warnings.length = 0;
              if (settings.translationMode !== 'claude') clearCredentialBlocks();
              completedElements = new WeakSet();
              partialElements = new WeakSet();
              overlay.clear();
              // Claude modunda temizlik, sayfadaki görselleri kendiliğinden yeniden ücretli çeviriye göndermez.
              if (settings.translationMode === 'claude') {
                for (const state of watcher.states.values()) pausedKeys.add(state.key);
                onWarning('Önbellek temizlendi. Bu sayfayı Claude ile yeniden çevirmek için Geçerli sayfayı çevir düğmesini kullanın.');
              }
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
    // 1'in solundaki tuş (Backquote) basılı tutulduğu sürece özgün sayfa görünür. Yazı yazılırken ve kısayollarda çalışmaz.
    function onPeek(e) {
      if (e.type === 'keydown') {
        const el = e.composedPath()[0];
        if (e.code !== 'Backquote' || e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey ||
            el?.isContentEditable || /^(?:INPUT|TEXTAREA|SELECT)$/.test(el?.tagName)) return;
        overlay.setPeek(true);
      } else if (e.type === 'blur' || e.code === 'Backquote') overlay.setPeek(false);
    }
    for (const type of ['keydown','keyup']) window.addEventListener(type, onPeek, true);
    window.addEventListener('blur', onPeek);
    function destroy() {
      generation++;
      session.abort();
      chrome.runtime.onMessage.removeListener(onMessage);
      nav?.removeEventListener("navigatesuccess", onNavEvent);
      window.removeEventListener("popstate", onNavEvent);
      window.removeEventListener("hashchange", onNavEvent);
      for (const type of ['keydown','keyup']) window.removeEventListener(type, onPeek, true);
      window.removeEventListener('blur', onPeek);
      chrome.storage.onChanged.removeListener(storageChanged);
      navTimers.forEach(clearTimeout);
      watcher.stop();
      queue.cancelAll({ includeRunning: true });previewQueue.cancelAll({ includeRunning: true });previewTranslator?.local?.destroy();
      clearInterval(feeder);
      overlay.destroy();translator.local?.destroy();
      // RemoteCache bağlantısını arka plan yönetir.
    }
    const initialGeneration = generation;
    let settingsFailed = false;
    void loadSettings().catch(() => { settingsFailed = true; return DEFAULT_SETTINGS; }).then(async (s) => {
      if (session.signal.aborted) return;
      if (generation === initialGeneration) baseSettings = s;
      await readSeries();
      if (settingsFailed) onWarning('Ayarlar okunamadı; varsayılan ayarlar kullanılıyor.');
      if (!session.signal.aborted) watcher.start();
    });
    return destroy;
  }
  function start() {
    const originsKey = 'mangaflow.readerOrigins';
    const allowed = origins => Array.isArray(origins) && origins.includes(location.origin);
    window.__mangaflow?.destroy();
    let stopPage, stopped = false, revision = 0;
    const held = new Set();
    function applyPower(enabled) {
      if (enabled) stopPage ??= startPage(destroy, held);
      else {
        try { stopPage?.(); } finally { stopPage = undefined; }
      }
    }
    function onStorage(changes, area) {
      if (area !== 'local' || (!changes[ENABLED_KEY] && !changes[originsKey])) return;
      refreshPower();
    }
    function destroy() {
      stopped = true;
      chrome.storage.onChanged.removeListener(onStorage);
      applyPower(false);
      delete window.__mangaflow;
    }
    window.__mangaflow = { destroy };
    chrome.storage.onChanged.addListener(onStorage);
    function refreshPower() {
      const current = ++revision;
      void chrome.storage.local.get([ENABLED_KEY, originsKey]).then(stored => {
        if (!stopped && current === revision) applyPower(stored[ENABLED_KEY] !== false && allowed(stored[originsKey]));
      }).catch(() => { if (!stopped && current === revision) applyPower(false); });
    }
    refreshPower();
  }
  start();
})();

