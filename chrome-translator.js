// Chrome yerleşik çeviri (Translator API, Chrome 138+). Çeviri cihazda yapılır; dil paketini Chrome indirir.
// İçerik betiğinde, eklenti penceresinde ve offscreen belgesinde (klasik betik olarak) yüklenir.
(function (root) {
  "use strict";
  const C = root.MangaFlowTranslation;
  const PAIR = Object.freeze({ sourceLanguage: "en", targetLanguage: "tr" });
  const STATES = ["unavailable", "downloadable", "downloading", "available"];
  const MESSAGES = {
    unsupported: "Chrome yerleşik çeviri bu tarayıcıda yok; OPUS-MT kullanıldı.",
    unavailable: "Chrome yerleşik çeviri bu cihazda İngilizce→Türkçe için kullanılamıyor; OPUS-MT kullanıldı.",
    downloadable: "Chrome çeviri dil paketi henüz indirilmedi: Manga Çeviri penceresinde “Chrome çevirisini hazırla” düğmesine tıklayın. Bu arada OPUS-MT kullanıldı.",
    downloading: "Chrome çeviri dil paketi indiriliyor; bu arada OPUS-MT kullanıldı."
  };
  function fallbackMessage(state) { return MESSAGES[state] || MESSAGES.unavailable; }
  function browserMajor(nav = root.navigator) {
    const brand = nav?.userAgentData?.brands?.find(b => /Chrom/i.test(b.brand))?.version;
    return String(brand || /Chrom(?:e|ium)\/(\d+)/.exec(nav?.userAgent || "")?.[1] || "unknown");
  }
  // Önbellek kimliği: OPUS kayıtlarıyla karışmaz; Chrome sürümü değişince (model de değişebilir) yeniden çevrilir.
  function engineInfo(nav) { return Object.freeze({ ...C.CHROME, version: C.CHROME.version + "-chrome" + browserMajor(nav) }); }
  function abortIfCancelled(signal) { if (signal?.aborted) throw new DOMException("İptal edildi", "AbortError"); }

  class ChromeBuiltinTranslator {
    constructor(scope = root) { this.scope = scope; this.instance = null; }
    supported() { const T = this.scope.Translator; return !!T && typeof T.availability === "function" && typeof T.create === "function"; }
    /** "unsupported" | "unavailable" | "downloadable" | "downloading" | "available" */
    async availability() {
      if (!this.supported()) return "unsupported";
      try { const state = await this.scope.Translator.availability({ ...PAIR }); return STATES.includes(state) ? state : "unavailable"; }
      catch { return "unavailable"; }
    }
    /** Model yoksa Chrome indirmeyi yalnızca kullanıcı tıklamasıyla (geçici etkinleştirme) başlatır; bu yüzden prepare() açılır pencereden çağrılır. */
    create(monitor) {
      if (!this.supported()) return Promise.reject(Error(MESSAGES.unsupported));
      this.instance ??= Promise.resolve().then(() => this.scope.Translator.create({ ...PAIR, ...(monitor ? { monitor } : {}) })).catch(e => { this.instance = null; throw e; });
      return this.instance;
    }
    async prepare(onProgress = () => {}) {
      const translator = await this.create(m => m?.addEventListener?.("downloadprogress", e => onProgress(Number(e.loaded) || 0)));
      return translator.translate("Hello, my friend!");
    }
    async translate(raw, signal) {
      const request = C.normalizeRequest(raw), started = performance.now(), engine = engineInfo(this.scope.navigator);
      // Çevirmen zaten açıksa hazır olup olmadığı yeniden sorulmaz.
      if (!this.instance) { const state = await this.availability(); if (state !== "available") throw Error(fallbackMessage(state)); }
      const translator = await this.create(), dictionary = C.protectedGlossary(request);
      abortIfCancelled(signal);
      // Balonlar birlikte kuyruğa verilir (Chrome sırayla işler): balonlar arasında gidiş-dönüş beklenmez. Yinelenen metin bir kez çevrilir.
      const jobs = new Map();
      for (const b of request.balloons) if (!jobs.has(b.text)) jobs.set(b.text, this.translateBalloon(translator, b, request, dictionary, signal));
      let out;
      try { out = await Promise.all(request.balloons.map(b => jobs.get(b.text))); }
      catch (e) { if (!signal?.aborted) this.instance = null; throw e; } // Kapatılmaz: başka bir görsel hâlâ kullanıyor olabilir.
      return { translations: C.settle(out, request), engine, warnings: [], metrics: { elapsedMs: performance.now() - started } };
    }
    /** Önce balonun tamamı çevrilir (akıcı cümle). Ad/sözlük terimi korunmadıysa OPUS sağlayıcısı gibi terimin çevresi ayrı çevrilir. */
    async translateBalloon(translator, balloon, request, dictionary, signal) {
      const single = { balloons: [balloon], glossary: dictionary };
      const valid = text => { try { C.validate([text], single); return true; } catch { return false; } };
      const whole = String(await translator.translate(balloon.text, { signal }) ?? "").trim();
      if (valid(whole) || !C.terms(balloon.text, dictionary).length) return whole;
      abortIfCancelled(signal);
      return this.translateAroundTerms(translator, balloon.text, dictionary, signal);
    }
    async translateAroundTerms(translator, text, dictionary, signal) {
      const entries = C.terms(text, dictionary).sort(([a], [b]) => b.length - a.length);
      const regex = C.termRegex(entries.map(([s]) => s));
      const part = async s => /[A-Za-z]/.test(s) ? String(await translator.translate(s.trim(), { signal }) ?? "").trim() : s.trim();
      let from = 0, translated = "";
      for (const match of text.matchAll(regex)) {
        translated += (await part(text.slice(from, match.index))) + " " + entries.find(([s]) => s.toLowerCase() === match[0].toLowerCase())[1] + " ";
        from = match.index + match[0].length;
      }
      translated += await part(text.slice(from));
      return translated.replace(/\s+([,!.?])/g, "$1").replace(/\s+/g, " ").trim();
    }
    destroy() { const p = this.instance; this.instance = null; p?.then(t => t.destroy?.()).catch(() => {}); }
  }

  // Offscreen belgesi: içerik betiğinin dünyasında API yoksa veya dil paketi sitenin kökeninde görünmüyorsa eklenti kökeninde çevirir.
  function listen(runtime = root.chrome?.runtime) {
    const local = new ChromeBuiltinTranslator(root), jobs = new Map();
    const id = v => typeof v === "string" && v.length > 0 && v.length <= 64 ? v : null;
    runtime.onMessage.addListener((m, sender, reply) => {
      if (m?.target !== "chromeTranslator") return false;
      if (sender?.id !== runtime.id) { reply({ ok: false, error: "Yetkisiz istek" }); return false; }
      // İçerik betiği görseli bırakınca (kaydırma, bölüm değişimi) offscreen'deki çeviri de durur; kuyruk boşa dolmaz.
      if (m.op === "cancel") { const key = id(m.requestId); if (key) jobs.get(key)?.abort(); reply({ ok: true }); return false; }
      const key = id(m.requestId), controller = key && m.op === "translate" ? new AbortController() : null;
      if (controller) { jobs.get(key)?.abort(); jobs.set(key, controller); }
      (async () => m.op === "availability" ? local.availability() : m.op === "translate" ? local.translate(m.request, controller?.signal) : Promise.reject(Error("Bilinmeyen Chrome çeviri işlemi")))()
        .then(result => reply({ ok: true, result }), e => reply({ ok: false, error: e.message || String(e) }))
        .finally(() => { if (controller && jobs.get(key) === controller) jobs.delete(key); });
      return true;
    });
  }
  if (root.chrome?.runtime?.onMessage && /\/offscreen\.html$/.test(root.location?.pathname || "")) listen();

  root.MangaFlowChrome = { PAIR, MESSAGES, fallbackMessage, browserMajor, engineInfo, ChromeBuiltinTranslator, listen };
  if (typeof module !== "undefined" && module.exports) module.exports = root.MangaFlowChrome;
})(globalThis);
