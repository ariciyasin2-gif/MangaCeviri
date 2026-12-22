import './translation-contract.js';
import { pipeline, env, MarianTokenizer } from './vendor/transformers.min.js';
const C = globalThis.MangaFlowTranslation;
env.allowLocalModels = true;
env.allowRemoteModels = false;
env.localModelPath = new URL('./models/', import.meta.url).href;
env.useBrowserCache = false;
env.backends.onnx.wasm.wasmPaths = new URL('./vendor/', import.meta.url).href;
env.backends.onnx.wasm.numThreads = C.wasmThreads();
env.backends.onnx.wasm.proxy = false;

function abortIfCancelled(signal) { if (signal?.aborted) throw new DOMException('İptal edildi', 'AbortError'); }

// Do not pass progress_callback to transformers.js. chrome-extension:// responses carry no
// Content-Length, and with a callback transformers.js reads model files chunk by chunk, reallocating
// and copying the whole buffer for every 2 MB chunk (quadratic): ~30 s of the former ~38 s OPUS cold
// start. Without it, response.arrayBuffer() is used; only a coarse loading event is reported.
function reportLoading(progress, model) { progress?.({ status: 'initiate', file: model }); }

// Cümleler birlikte çevrilir (10 cümle: tek tek ~6,7 sn, 5'li gruplarla ~3,5 sn). Grup büyüdükçe iptal gecikir; 6 yeterli.
const BATCH = 6, MEMO_LIMIT = 3000;

// OPUS'un aynen geri verdiği ya da yanlış çevirdiği ("Yikes!" → "Yaşasın!") tek kelimelik replikler. Yalnızca anlamı bağlama göre
// değişmeyen kelimeler var; cümle tek bu kelimeden oluşuyorsa modele sorulmaz.
const SHOUTS = new Map(Object.entries({
  begone: 'Defol', dodge: 'Kaçın', parry: 'Savuştur', imbecile: 'Ahmak', nincompoop: 'Ahmak', nitwit: 'Ahmak', simpleton: 'Ahmak',
  vermin: 'Haşere', heathen: 'Kâfir', cheapskate: 'Cimri', freeloader: 'Beleşçi', imposter: 'Sahtekâr', lackey: 'Uşak', scapegoat: 'Günah keçisi',
  mage: 'Büyücü', archmage: 'Başbüyücü', necromancer: 'Ölü çağıran', warlord: 'Savaş ağası', duke: 'Dük', pickpocket: 'Yankesici',
  yikes: 'Eyvah', yuck: 'İğrenç', eureka: 'Buldum', hooray: 'Yaşasın', yippee: 'Yaşasın', achoo: 'Hapşu', ahem: 'Öhöm', phew: 'Oh be', ouch: 'Ah', kudos: 'Tebrikler'
}));
function shout(source) {
  const m = source.match(/^([A-Za-z]+)([.!?…]*)$/), known = SHOUTS.get(m?.[1].toLowerCase());
  return known && known + m[2];
}

export class OpusTranslator {
  constructor(progress) { this.progress = progress; this.model = null; this.memo = new Map(); }
  async describe() { return C.OPUS; }
  async load() {
    if (this.model) return this.model;
    reportLoading(this.progress, C.OPUS.model);
    // The fixed tokenizer is fetched while the ONNX sessions are being created.
    const tokenizer = Promise.all(['tokenizer-fixed.json', 'tokenizer_config.json'].map(f => fetch(new URL('./vendor/' + f, import.meta.url)).then(r => r.json())));
    this.model = Promise.all([pipeline('translation', C.OPUS.model, { revision: 'ce128ea834a090aca240e4e113e7756e06cc78e0', device: 'wasm', dtype: 'q8' }), tokenizer]).then(([model, [j, config]]) => {
      model.tokenizer = new MarianTokenizer(j, config);
      return model;
    }).catch(e => { this.model = null; throw e; });
    return this.model;
  }
  async translate(raw, _options, _expected, signal) {
    const request = C.normalizeRequest(raw), model = await this.load(), dictionary = C.protectedGlossary(request), started = performance.now();
    // OPUS often drops the second sentence of a balloon ("Are you okay? You look pale."), so translate one sentence at a time.
    // Önce cümleyi bütün olarak çevir. Terim atlanmışsa yalnızca o cümle için
    // sözcükleri ayıran eski yolu kullan. Doğrudan eşleşen sözlüğü modele yollama.
    const sentences = request.balloons.map(b=>C.splitSentences(b.text));
    const plans = new Map();
    for(const text of sentences.flat()){
      const parts=this.segments(text,dictionary);
      const exact=parts.every(p=>!p.source);
      plans.set(text,{parts,exact,entries:C.terms(text,dictionary)});
    }
    const done=await this.translateAll(model,[...plans].filter(([,p])=>!p.exact).map(([text])=>text),signal);
    const retry=new Set();
    for(const [text,plan] of plans){
      if(plan.exact)continue;
      let translated=done.get(text);
      // Çekimli terim ("gölge ordumuz", "Kılıcı") korunmuş sayılır; parçalı çeviriye düşülmez.
      for(const [source,target] of plan.entries.sort(([a],[b])=>b.length-a.length)){
        if(!C.hasTerm(translated,target))
          translated=translated.replace(C.termRegex([source]),()=>target);
      }
      if(plan.entries.every(([,term])=>C.hasTerm(translated,term)))
        plan.translation=translated;
      else for(const p of plan.parts)if(p.source)retry.add(p.source);
    }
    const fragments=retry.size ? await this.translateAll(model,[...retry],signal) : new Map();
    const out=sentences.map(list=>list.map(text=>{
      const plan=plans.get(text);
      return plan.translation??this.assemble(plan.parts,fragments);
    }).join(' ').replace(/\s+/g,' ').trim());
    return { translations: C.settle(out, request), engine: C.OPUS, warnings: [], metrics: { elapsedMs: performance.now() - started } };
  }
  /** Cümleyi çevrilecek parçalara ({source}) ve aynen kalacak sözlük terimi/noktalamaya ({literal}) ayırır. */
  segments(text, dictionary) {
    const whole=Object.entries(dictionary).find(([source])=>source.trim().toLocaleLowerCase('en')===text.trim().toLocaleLowerCase('en'));
    if(whole)return [{literal:whole[1]}];
    const entries = C.terms(text, dictionary).sort(([a], [b]) => b.length - a.length);
    if (!entries.length) return [{ source: text }];
    const parts = [], add = s => { if (s) parts.push(/[A-Za-z]/.test(s) ? { source: s.trim() } : { literal: s }); };
    let from = 0;
    for (const match of text.matchAll(C.termRegex(entries.map(([s]) => s)))) {
      add(text.slice(from, match.index));
      parts.push({ literal: entries.find(([s]) => s.toLowerCase() === match[0].toLowerCase())[1] });
      from = match.index + match[0].length;
    }
    add(text.slice(from));
    return parts;
  }
  assemble(parts, done) { return parts.map(p => p.source ? ' ' + done.get(p.source) + ' ' : p.literal).join('').replace(/\s+/g, ' ').replace(/\s+([,!.?])/g, '$1').trim(); }
  /** Benzer uzunluktaki parçaları birlikte çevirir; sık tekrarlanan replikler ("Huh?") bellekteki sonuçtan gelir. */
  async translateAll(model, sources, signal) {
    const done = new Map(), pending = [];
    for (const s of sources) { const fixed = shout(s); if (fixed) done.set(s, fixed); else if (this.memo.has(s)) done.set(s, this.memo.get(s)); else pending.push(s); }
    pending.sort((a, b) => a.length - b.length);
    for (let i = 0; i < pending.length; i += BATCH) {
      // Olay döngüsüne kısa dönüş: aksi halde 'cancel' mesajı iş bitene kadar işlenmez.
      await new Promise(resolve => setTimeout(resolve, 0));
      abortIfCancelled(signal);
      const group = pending.slice(i, i + BATCH);
      const result = await model(group, { max_new_tokens: Math.min(192, 24 + Math.ceil(group.at(-1).length / 2)), num_beams: 1 });
      group.forEach((s, k) => {
        const text = C.trimRepeats(s, (Array.isArray(result[k]) ? result[k][0] : result[k]).translation_text);
        done.set(s, text); this.memo.set(s, text);
        if (this.memo.size > MEMO_LIMIT) this.memo.delete(this.memo.keys().next().value);
      });
    }
    return done;
  }
  async clearCache() { this.memo.clear(); if (this.model) { const model=await this.model; await model.dispose(); } this.model=null; }
  async dispose() { await this.clearCache(); }
}

export class OllamaTranslator {
  constructor(rpc) { this.rpc = rpc; }
  describe(options) { return this.rpc('describe', { options }); }
  translate(request, options, expected) { return this.rpc('translate', { request, options, expected }); }
  async dispose() {}
}

export class TranslatorRouter {
  constructor(progress, rpc) { this.providers = { opus: new OpusTranslator(progress), ollama: new OllamaTranslator(rpc) }; this.active = null; }
  async activate(mode) { if (this.active && this.active !== mode) await this.providers[this.active].dispose(); this.active = mode; }
  async clearCache() { await this.providers.opus.clearCache(); }
  async describe(raw) {
    const options = C.options(raw);
    try {
      const engine = await this.providers[options.translationMode].describe(options);
      await this.activate(options.translationMode);
      return {engine, warnings: []};
    }
    catch (e) { if (!options.allowOpusFallback || options.translationMode === 'opus') throw e; await this.activate('opus'); return { engine: C.OPUS, warnings: ['TranslateGemma kullanılamadı; izninizle OPUS-MT kullanıldı. ' + e.message] }; }
  }
  async translate(raw, rawOptions, expected, signal) {
    abortIfCancelled(signal);
    const options = C.options(rawOptions), request = C.normalizeRequest(raw);
    // OllamaClient.translate her istekte güncel model özetini zaten doğrular.
    const knownGemma = options.translationMode === 'ollama' && expected?.id === 'ollama'
      && expected.model === options.ollamaModel && options.ollamaEnabled;
    const {engine, warnings} = knownGemma ? {engine: expected, warnings: []} : await this.describe(options);
    abortIfCancelled(signal);
    try {
      const result = await this.providers[engine.id].translate(request, options, engine.id === expected?.id ? expected : engine, signal);
      if (knownGemma) await this.activate('ollama');
      return { ...result, warnings: [...new Set([...warnings, ...result.warnings])] };
    } catch (e) {
      if (signal?.aborted || !options.allowOpusFallback || engine.id === 'opus') throw e;
      await this.activate('opus');
      const result = await this.providers.opus.translate(request, options, undefined, signal);
      result.warnings.push('TranslateGemma çıktısı kullanılamadı; izninizle OPUS-MT kullanıldı. ' + e.message);
      return result;
    }
  }
}
