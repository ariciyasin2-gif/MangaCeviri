import './translation-contract.js';
import './chrome-translator.js';
import { readLines } from './stream-lines.js';
const C = globalThis.MangaFlowTranslation;
// Toplu istek sınırı: kaynak ve çeviri birlikte 2048 token'lık bağlama rahat sığmalı.
const GEMMA_REVISION = '-batch3-context3-quality1', GEMMA_BATCH_CHARS = 1200, MODEL_INFO_TTL = 15000;
// Hibrit sayfa başına tek istek atar. hybrid-translator.js içindeki REVIEW_LINES ve REVIEW_CHARS ile aynı kalmalı.
const HYBRID_LINES = 6, HYBRID_CHARS = 1200;
// Yalnızca bütün replik eşleşir; cümle içindeki gerçek/literal kullanıma dokunulmaz.
const IDIOMS = new Map([["i'm all ears", 'Seni dinliyorum.'], ['long time no see', 'Uzun zamandır görüşmüyoruz!'], ["you're pulling my leg", 'Benimle dalga geçiyorsun!']]);
const idiomKey = text => text.trim().toLowerCase().replace(/[’‘]/g, "'").replace(/[.!?]+$/g, '').trim();
export class OllamaClient {
  constructor(fetcher = (...args) => globalThis.fetch(...args)) { this.fetcher = fetcher; this.memo = new Map(); this.modelInfo = new Map(); }
  clearCache() { this.memo.clear(); this.modelInfo.clear(); }
  async json(endpoint, path, body, signal) {
    const timeout = AbortSignal.timeout(body ? 180000 : 5000);
    let response;
    try { response = await this.fetcher(endpoint + path, { method: body ? 'POST' : 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store', mode: 'cors', targetAddressSpace: 'loopback', headers: body ? { 'Content-Type': 'application/json' } : {}, ...(body ? { body: JSON.stringify(body) } : {}), signal: signal ? AbortSignal.any([signal, timeout]) : timeout }); }
    catch (e) { if (signal?.aborted) throw new DOMException('İptal edildi', 'AbortError'); if (timeout.aborted) throw Error('Ollama yanıtı zaman aşımına uğradı (' + (body ? '180' : '5') + ' saniye).'); throw Error('Ollama bağlantısı kurulamadı. Adresi ve tarayıcının yerel ağ erişimini kontrol edin. Teknik ayrıntı: ' + e.name + ': ' + e.message); }
    if (response.status === 403) throw Error('Ollama erişimi reddetti (403). OLLAMA_ORIGINS içine yalnızca bu eklentinin chrome-extension:// kimliğini ekleyip Ollama’yı yeniden başlatın.');
    if (!response.ok) throw Error('Ollama HTTP ' + response.status + (response.status === 404 ? ': Seçilen model yüklü değil; önce ollama pull komutunu çalıştırın.' : '')); 
    try {
      if (body?.stream && /ndjson/i.test(response.headers.get('content-type') || '')) return await this.collect(response);
      const text = await response.text(); if (text.length > 1024 * 1024) throw Error('Ollama yanıtı güvenli boyut sınırını aştı.');
      try { return JSON.parse(text); } catch { throw Error('Ollama geçerli JSON yanıtı döndürmedi.'); }
    } catch (e) {
      if (signal?.aborted) throw new DOMException('İptal edildi', 'AbortError');
      if (timeout.aborted) throw Error('Ollama yanıtı zaman aşımına uğradı (' + (body ? '180' : '5') + ' saniye).');
      throw e;
    }
  }
  // Akışlı sohbet yanıtındaki parçaları birleştirir. Son parça süreleri ve done/done_reason bilgisini taşır;
  // bağlantı done:true gelmeden koparsa sonuç done:false kalır ve çağıran onu kesik sayar.
  async collect(response) {
    let content = '', last = null;
    await readLines(response, line => {
      if (!line.trim()) return;
      let part; try { part = JSON.parse(line); } catch { throw Error('Ollama geçerli JSON yanıtı döndürmedi.'); }
      if (part.error) throw Error('Ollama hatası: ' + String(part.error).slice(0, 200));
      content += part.message?.content || '';
      last = part;
    }, 1024 * 1024, 'Ollama yanıtı güvenli boyut sınırını aştı.');
    if (!last) throw Error('Ollama boş yanıt döndürdü.');
    return { ...last, done: last.done === true, message: { role: 'assistant', ...last.message, content } };
  }
  async describe(raw, signal) {
    const o = C.options(raw); if (!o.ollamaEnabled) throw Error('Ollama bağlantısı kapalı. Önce ayarlardan açıkça etkinleştirin.');
    const cacheKey=o.ollamaEndpoint+'|'+o.ollamaModel, cached=this.modelInfo.get(cacheKey);
    if(cached&&cached.expires>Date.now())return cached.engine;
    const result = await this.json(o.ollamaEndpoint, '/api/tags', null, signal);
    const model = result.models?.find(m => m.name === o.ollamaModel || m.model === o.ollamaModel);
    if (!model || !/^(?:sha256:)?[a-f0-9]{64}$/i.test(model.digest || '')) throw Error('Seçilen model kurulu değil veya model özeti doğrulanamadı. Önce ollama pull ' + o.ollamaModel + ' çalıştırın.');
    // İstem biçimi değişince yalnızca TranslateGemma'nın önbelleği yenilenir.
    const engine={ id: 'ollama', model: o.ollamaModel, version: model.digest + GEMMA_REVISION };
    this.modelInfo.set(cacheKey,{engine,expires:Date.now()+MODEL_INFO_TTL});
    return engine;
  }
  async translate(raw, settings, signal, expected) {
    const o = C.options(settings), request = C.normalizeRequest(raw), engine = await this.describe(o, signal);
    if (expected && expected.version !== engine.version) throw Error('Ollama model sürümü değişti; çeviriyi yeniden başlatın.');
    return this.translateGemma(request, o, engine, performance.now(), signal);
  }
  // Hibrit yalnızca seçilen satırları gözden geçirir. Eksik satırda ek üretim isteği başlatmaz.
  reviewInput(raw,engine,context) {
    const Ctx=C.normalizeRequest(raw);
    const lines=Ctx.balloons.map(b=>b.text.replace(/\s+/g,' '));
    if(lines.length>HYBRID_LINES || lines.join('\n').length>HYBRID_CHARS)throw Error('Hibrit istek sınırı aşıldı.');
    const previous=(Array.isArray(context)?context:typeof context==='string'?[context]:[]).slice(-3).map(x=>String(x).replace(/\s+/g,' ').trim()).filter(x=>x&&x.length<=400);
    const terms=Object.entries(Ctx.glossary).filter(([k])=>C.termRegex([k]).test(lines.join(' ')));
    const prompt=(terms.length?'Use these terms; Turkish suffixes may be added: '+JSON.stringify(terms)+'\n':'')+(previous.length?'Earlier English dialogue for context only; do not translate it:\n'+previous.join('\n')+'\n\n':'')+
      'Translate each following English line into Turkish. Output exactly '+lines.length+' Turkish line'+(lines.length===1?'':'s'), input=lines;
    const key=JSON.stringify(['hybrid-v5',engine.version,terms,previous,lines]);
    return {key,input,previous,prompt:prompt+' in the same order, with no labels or explanations:\n'+lines.join('\n')};
  }
  cachedReview(raw,engine,context){
    const {key}=this.reviewInput(raw,engine,context),cached=this.memo.get(key);
    return cached ? {...cached,metrics:{...cached.metrics,requests:0}} : null;
  }
  async refine(raw,settings,signal,expected,context) {
    const engine=await this.describe(settings,signal);
    if(expected.version!==engine.version)throw Error('TranslateGemma sürümü değişti. Çeviriyi yenileyin.');
    const {key,input,previous,prompt}=this.reviewInput(raw,engine,context);
    const cached=this.cachedReview(raw,engine,context);
    if(cached)return cached;
    const answer=await this.json(settings.ollamaEndpoint,'/api/chat',{
      model:engine.model,stream:true,keep_alive:(globalThis.navigator?.deviceMemory||4)<=8?0:'2m',
      messages:[{role:'user',content:prompt}],
      options:{temperature:0,seed:42,num_ctx:2048,num_predict:Math.min(896,64+Math.ceil(input.join('').length*.85))}
    },signal);
    signal?.throwIfAborted();
    const output=String(answer.message?.content||'').trim().split(/\n+/).map(line=>line.trim()).filter(Boolean);
    if(answer.done===false || answer.done_reason==='length'||output.length!==input.length)
      throw Error('TranslateGemma yanıtı eksik veya satır sayısı değişti.');
    const result={translations:output,metrics:{requests:1,context:previous.length}};
    this.memo.set(key,result);
    if(this.memo.size>256)this.memo.delete(this.memo.keys().next().value);
    return result;
  }
  /** TranslateGemma: balonlar tek istekte, satır satır çevrilir (istem bir kez okunur). Satır sayısı tutmazsa hepsi, doğrulanamayan
   *  satır varsa yalnızca o balon ayrıca çevrilir. Ad/sözlük koruması Chrome çevirisiyle ortaktır (translateBalloon). */
  async translateGemma(request, o, engine, started, signal) {
    const metrics = { loadMs: 0, evalMs: 0, memoHits: 0, idiomHits: 0, requests: 0 }, dictionary = C.protectedGlossary(request), out = [];
    const ask = async text => {
      if (signal?.aborted) throw new DOMException('İptal edildi', 'AbortError');
      const key = JSON.stringify([engine.version, text]);
      if (this.memo.has(key)) { metrics.memoHits++; return this.memo.get(key); }
      metrics.requests++;
      const reply = await this.json(o.ollamaEndpoint, '/api/chat', { model: o.ollamaModel, stream: true, messages: [{ role: 'user', content: C.gemmaPrompt(text) }], keep_alive: '5m', options: { temperature: 0, seed: 42, num_ctx: 2048, num_predict: 512 } }, signal);
      metrics.loadMs += (reply.load_duration || 0) / 1e6; metrics.evalMs += (reply.eval_duration || 0) / 1e6;
      const result = { text: String(reply.message?.content || ''), cut: reply.done === false || reply.done_reason === 'length' };
      if (signal?.aborted) throw new DOMException('İptal edildi', 'AbortError');
      if (!result.cut && result.text.trim() && result.text.length <= 12000) { this.memo.set(key, result); if (this.memo.size > 256) this.memo.delete(this.memo.keys().next().value); }
      return result;
    };
    const model = { translate: async text => {
      const reply = await ask(text);
      if (reply.cut) throw Error('Ollama çevirisi tamamlanmadan kesildi.');
      return reply.text.replace(/\s+/g, ' ').trim();
    } };
    const valid = (text, balloon) => { try { C.validate([text], { balloons: [balloon], glossary: dictionary }); return true; } catch { return false; } };
    // Deyim kalıbı olan balon isteğe girmez; kalanlar yine tek istekte çevrilir (önceden bir deyim bütün grubu tek tek istekle çevirtiyordu).
    const idioms = request.balloons.map(b => { const tr = IDIOMS.get(idiomKey(b.text)); return tr && !C.terms(b.text, dictionary).length && valid(tr, b) ? tr : null; });
    const rest = request.balloons.filter((_, i) => !idioms[i]), sources = rest.map(b => b.text.replace(/\s+/g, ' ')), lines = new Map();
    if (sources.length > 1 && sources.join('\n').length <= GEMMA_BATCH_CHARS) {
      const reply = await ask(sources.join('\n')), rows = reply.cut ? [] : reply.text.split(/\n+/).map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
      if (rows.length === sources.length) rest.forEach((b, i) => lines.set(b.id, rows[i]));
    }
    const helper = new globalThis.MangaFlowChrome.ChromeBuiltinTranslator({});
    for (const [i, balloon] of request.balloons.entries()) {
      if (signal?.aborted) throw new DOMException('İptal edildi', 'AbortError');
      if (idioms[i]) { metrics.idiomHits++; out.push(idioms[i]); continue; }
      const line = lines.get(balloon.id);
      out.push(line && valid(line, balloon) ? line : await helper.translateBalloon(model, balloon, request, dictionary, signal));
    }
    return { translations: C.settle(out, request), engine, warnings: [], metrics: { elapsedMs: performance.now() - started, ...metrics } };
  }
  async dispose() {}
}
