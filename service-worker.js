import './translation-contract.js';
import './manga-fonts.js';
import {OllamaClient} from './ollama-client.js';
import {ClaudeClient,CLAUDE_KEY,engineFor} from './claude-client.js';
const ENABLED_KEY = 'mangaflow.enabled';
const CONTENT_SCRIPTS = ['translation-contract.js','chrome-translator.js','manga-fonts.js','font-matcher.js','overlay-renderer.js','hybrid-translator.js','chapter-memory.js', 'content.js'];
const PAUSED = 'MangaFlow kapalı.';
let engineInit;
const imageDownloads = new Map();
let powerChange = Promise.resolve();
let activeWork = new AbortController();

async function requireEnabled() {
  const signal = activeWork.signal;
  const stored = await chrome.storage.local.get(ENABLED_KEY);
  if (stored[ENABLED_KEY] === false || signal.aborted) throw Error(PAUSED);
  return signal;
}

function setGlobalEnabled(enabled) {
  const update = powerChange.catch(() => {}).then(async () => {
    // Açma bildirimi gelmeden yeni oturumun istekleri kabul edilebilir olmalı.
    if (enabled && activeWork.signal.aborted) activeWork = new AbortController();
    await chrome.storage.local.set({ [ENABLED_KEY]: enabled });
    if (!enabled) {
      activeWork.abort(Error(PAUSED));
      await engineInit?.catch(() => {});
      if (await chrome.offscreen.hasDocument()) await chrome.offscreen.closeDocument();
    }
    return { ok: true, enabled };
  });
  powerChange = update;
  return update;
}

function ensureEngine(signal) {
  engineInit ??= (async () => {
    if (!await chrome.offscreen.hasDocument()) {
      signal.throwIfAborted();
      await chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['WORKERS'],
        justification: 'Yerel OCR ve çeviri worker motorlarını çalıştırmak'
      });
    }
    for (let attempt = 0; attempt < 60; attempt++) {
      signal.throwIfAborted();
      try {
        if ((await chrome.runtime.sendMessage({ target: 'engine', op: 'state' }))?.ok) return;
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw Error('Yerel motor sayfası başlatılamadı.');
  })().finally(() => { engineInit = undefined; });
  return engineInit;
}
async function inject(tabId){await chrome.scripting.executeScript({target:{tabId},files:CONTENT_SCRIPTS});}
const mangaFontAssets = new Map();
function readMangaFont(name) {
  const font = globalThis.MangaFlowFonts.find(name);
  if (!font) throw Error('Bilinmeyen manga yazı tipi.');
  if (!mangaFontAssets.has(name)) {
    const loading = (async () => {
      const response = await fetch(chrome.runtime.getURL('assets/fonts/' + font.file));
      if (!response.ok) throw Error('Paketli yazı tipi okunamadı.');
      const bytes = new Uint8Array(await response.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i += 8192) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      }
      return btoa(binary);
    })().catch(error => {
      mangaFontAssets.delete(name);
      throw error;
    });
    mangaFontAssets.set(name, loading);
  }
  return mangaFontAssets.get(name);
}
chrome.runtime.onMessage.addListener((m,s,reply)=>{if(m.target==='engine')return false;
const run=async()=>{
if(m.type==='setGlobalEnabled'){
  if(s.id!==chrome.runtime.id||s.url?.split(/[?#]/)[0]!==chrome.runtime.getURL('popup/popup.html')||typeof m.enabled!=='boolean')throw Error('Geçersiz açma/kapatma isteği.');
  return setGlobalEnabled(m.enabled);
}
if (m.type === 'cancelImage') {
  imageDownloads.get(m.requestId)?.abort();
  return {ok: true};
}
if(m.type==='engine'&&m.op==='cancel'){
  if(!await chrome.offscreen.hasDocument())return {ok:true};
  return chrome.runtime.sendMessage({...m,target:'engine'}).catch(()=>({ok:true}));
}
const signal=await requireEnabled();
if(m.type==='inject'){await inject(m.tabId);return {ok:true};}
if(m.type==='mangaFont'){
  if(s.id!==chrome.runtime.id)throw Error('Yetkisiz yazı tipi isteği.');
  const result=await readMangaFont(m.name);signal.throwIfAborted();return {ok:true,result};
}
if (m.type === 'engine' && m.op === 'state') {
  if (!await chrome.offscreen.hasDocument()) return {ok: true, result: 'Motorlar ilk görselde yüklenir'};
  return chrome.runtime.sendMessage({target: 'engine', op: 'state'});
}
if(m.type==='engine'){await ensureEngine(signal);signal.throwIfAborted();return chrome.runtime.sendMessage({...m,target:'engine'});}
// Chrome yerleşik çeviri, içerik betiğinde kullanılamazsa eklenti kökenindeki offscreen belgesinde denenir.
if(m.type==='chromeTranslator'){if(!['availability','translate'].includes(m.op))throw Error('Bilinmeyen Chrome çeviri işlemi');await ensureEngine(signal);signal.throwIfAborted();return chrome.runtime.sendMessage({type:m.type,op:m.op,request:m.request,target:'chromeTranslator'});}
if (m.type === 'imageData') {
  const url = new URL(m.url);
  if (!['https:', 'http:'].includes(url.protocol)) throw Error('Desteklenmeyen görsel adresi');
  const controller = new AbortController();
  const requestId = m.requestId || crypto.randomUUID();
  imageDownloads.set(requestId, controller);
  try {
    const allowed = await chrome.permissions.contains({origins: [url.origin + '/*']});
    if (!allowed) throw Error('Görsel alan adı için erişim izni gerekli: ' + url.origin);
    const download = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(30000)]);
    download.throwIfAborted();
    const response = await fetch(url.href, {credentials: 'omit', signal: download});
    if (!response.ok) throw Error('Görsel HTTP ' + response.status);
    const limit = 24 * 1024 * 1024;
    if (Number(response.headers.get('content-length')) > limit) {
      controller.abort();
      throw Error('Görsel 24 MB sınırını aşıyor');
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > limit) throw Error('Görsel 24 MB sınırını aşıyor');
    let binary = '';
    for (let i = 0; i < bytes.length; i += 32768) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
    }
    const mime = response.headers.get('content-type') || 'image/png';
    return {ok: true, result: 'data:' + mime + ';base64,' + btoa(binary)};
  } finally {
    imageDownloads.delete(requestId);
  }
}
return null;
};
if(!['setGlobalEnabled','inject','engine','chromeTranslator','imageData','cancelImage','mangaFont'].includes(m.type))return false;run().then(reply).catch(e=>reply({ok:false,error:e.message}));return true;});
async function register(){const p=await chrome.permissions.getAll();const matches=(p.origins||[]).filter(x=>/^https?:/.test(x)&&!x.includes('huggingface')&&!x.includes('xethub')&&!/localhost|127\.0\.0\.1|\[::1\]|api\.anthropic\.com/.test(x));await chrome.scripting.unregisterContentScripts();if(matches.length)await chrome.scripting.registerContentScripts([{id:'mangaflow-sites',matches,js:CONTENT_SCRIPTS,runAt:'document_idle'}]);}
chrome.permissions.onAdded.addListener(()=>void register());chrome.permissions.onRemoved.addListener(()=>void register());chrome.runtime.onInstalled.addListener(()=>void register());
const ollamaClient=new OllamaClient(),ollamaJobs=new Map();
let hybridLane=Promise.resolve();
chrome.runtime.onMessage.addListener((m,s,reply)=>{
const hybrid=m.type==='hybridRpc'||m.type==='hybridCancel';
if(!hybrid&&!['ollamaRpc','ollamaProbe','ollamaCancel'].includes(m.type))return false;
const fromOffscreen=s.url===chrome.runtime.getURL('offscreen.html');
if(s.id!==chrome.runtime.id||(hybrid ? !(fromOffscreen || (s.tab && m.operation==='describe') || (s.tab && m.type==='hybridCancel')) : !s.url?.startsWith(chrome.runtime.getURL('')))){reply({ok:false,error:'Ollama yalnızca eklenti arayüzünden veya yerel motorundan çağrılabilir.'});return false;}
const jobKey=hybrid?'hybrid-'+(fromOffscreen?'engine':s.tab.id)+'-'+m.requestId:m.requestId;
if(m.type==='ollamaCancel'||m.type==='hybridCancel'){ollamaJobs.get(jobKey)?.abort();reply({ok:true});return false;}
(async()=>{const power=await requireEnabled();const raw=(await chrome.storage.local.get('mangaflow.settings'))['mangaflow.settings']||{},o=globalThis.MangaFlowTranslation.options(raw);
if(hybrid && o.translationMode!=='hybrid')throw Error('Hibrit mod kapalı.');
if(!o.ollamaEnabled)throw Error('Ollama bağlantısı kapalı; açık onay olmadan bağlantı kurulmaz.');
if(m.options&&(m.options.ollamaEndpoint!==o.ollamaEndpoint||m.options.ollamaModel!==o.ollamaModel))throw Error('Ollama ayarları değişti; işlemi yeniden başlatın.');
const u=new URL(o.ollamaEndpoint);if(!await chrome.permissions.contains({origins:[u.origin+'/*']}))throw Error('Yerel Ollama için eklenti erişim izni verilmedi.');
const controller=new AbortController(),id=jobKey||crypto.randomUUID();ollamaJobs.set(id,controller);
const signal=AbortSignal.any([power,controller.signal]);
try{signal.throwIfAborted();
if(hybrid && !['describe','refine','cachedReview'].includes(m.operation))throw Error('Bilinmeyen hibrit işlem.');
if(hybrid && m.operation==='cachedReview'){
  if(!m.expected || m.expected.model!==o.ollamaModel)throw Error('TranslateGemma modeli değişti.');
  return {ok:true,result:ollamaClient.cachedReview(m.request,m.expected,m.context)};
}
if(hybrid && m.operation==='refine'){
  if (!m.expected || m.expected.model!==o.ollamaModel) throw Error('TranslateGemma modeli değişti.');
  const pending=hybridLane.then(async()=>{
    signal.throwIfAborted();
    const latest=globalThis.MangaFlowTranslation.options((await chrome.storage.local.get('mangaflow.settings'))['mangaflow.settings']);
    if(!latest.ollamaEnabled||latest.translationMode!=='hybrid'||latest.ollamaEndpoint!==o.ollamaEndpoint)throw Error('Hibrit mod ayarı değişti.');
    return ollamaClient.refine(m.request,o,signal,m.expected,m.context);
  });
  hybridLane=pending.catch(()=>{});
  const result=await pending;
  return {ok:true,result};
}
const result=m.type==='ollamaProbe'||m.operation==='describe'?await ollamaClient.describe(o,signal):await ollamaClient.translate(m.request,o,signal,m.expected);return {ok:true,result};}finally{ollamaJobs.delete(id);}
})().then(reply).catch(e=>reply({ok:false,error:e.message||String(e)}));return true;});

// İsteğe bağlı Claude API çevirisi: anahtar yalnızca burada okunur; içerik betiği yalnızca metin ve balon kırpıntılarını gönderir.
const claudeClient=new ClaudeClient(),claudeJobs=new Map();
async function claudeSetup(){const raw=(await chrome.storage.local.get(['mangaflow.settings',CLAUDE_KEY])),key=raw[CLAUDE_KEY],o=globalThis.MangaFlowTranslation.options(raw['mangaflow.settings']||{});
  if(!key)throw Error('Bu eklenti kopyasında Claude API anahtarı kayıtlı değil. API anahtarını girip Kaydet ve sına düğmesine basın.');if(!await chrome.permissions.contains({origins:['https://api.anthropic.com/*']}))throw Error('Claude API için erişim izni verilmedi. Kaydet ve sına düğmesiyle izin verin.');return {key,model:o.claudeModel,...globalThis.MangaFlowTranslation.memoryOptions(raw["mangaflow.settings"])};}
chrome.runtime.onMessage.addListener((m,s,reply)=>{
if(!['claudeStatus','claudeTranslate','claudeProbe','claudeCancel'].includes(m.type))return false;
if(s.id!==chrome.runtime.id){reply({ok:false,error:'Yetkisiz istek'});return false;}
if(m.type==='claudeCancel'){claudeJobs.get(m.requestId)?.abort();reply({ok:true});return false;}
(async()=>{const power=await requireEnabled();if(m.type==='claudeStatus'){try{const {model}=await claudeSetup();return {ok:true,result:{ready:true,engine:engineFor(model)}};}catch(e){return {ok:true,result:{ready:false,reason:e.message}};}}
  const {key,model,chapterMemory,memoryDepth}=await claudeSetup(),controller=new AbortController(),id=m.requestId||crypto.randomUUID();claudeJobs.set(id,controller);
  const signal=AbortSignal.any([power,controller.signal]);
  try{signal.throwIfAborted();if(m.type==='claudeProbe')return {ok:true,result:{model,sample:await claudeClient.probe(key,model,signal)}};
    if(m.expected&&m.expected.model!==model)throw Error('Claude modeli değişti; görsel yeniden çevrilecek.');
    if(m.request.previous?.length && (!chapterMemory || m.request.previous.length > memoryDepth))throw Error('Bölüm hafızası ayarı değişti. Sayfayı yenileyin.');
    return {ok:true,result:await claudeClient.translate(key,model,m.request,m.crops||{},signal)};}finally{claudeJobs.delete(id);}
})().then(reply).catch(e=>reply({ok:false,error:e.message||String(e)}));return true;});
