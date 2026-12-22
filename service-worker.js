import './english-words.js';
import './translation-contract.js';
import './manga-fonts.js';
import './content-store.js';
import {OllamaClient} from './ollama-client.js';
import {ClaudeClient,engineFor} from './claude-client.js';
import {claudeKeys,CLAUDE_KEY_VERIFIED} from './claude-key-store.js';
import {CLAUDE_USAGE_KEY,addUsage,emptyUsage} from './claude-usage.js';
const ENABLED_KEY = 'mangaflow.enabled';
const CONTENT_SCRIPTS = ['english-words.js','translation-contract.js','chrome-translator.js','manga-fonts.js','font-matcher.js','overlay-renderer.js','hybrid-translator.js','chapter-memory.js','content-store.js','content.js'];
const PAUSED = 'Manga Çeviri kapalı.';
let engineInit;
// Sayfa betiğinin iptal edebildiği işler: requestId → AbortController.
const requests = new Map();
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
async function isReader(origin) {
  const saved=(await chrome.storage.local.get(READER_ORIGINS))[READER_ORIGINS];
  return Array.isArray(saved) && saved.includes(origin) && !!sitePattern(origin);
}
async function inject(tabId,requested){
  const tab=await chrome.tabs.get(tabId);
  const origin=new URL(tab.url).origin;
  if((requested && requested!==origin)||!await isReader(origin))throw Error('Bu okuma adresi için izin verilmedi.');
  await chrome.scripting.executeScript({target:{tabId},files:CONTENT_SCRIPTS});
}
// Yeni Chrome sürümlerinde yerleşik base64 kodlayıcı kullanılır (1,1 MB görselde ~50 ms yerine ~0,5 ms).
function base64(bytes) {
  if (bytes.toBase64) return bytes.toBase64();
  let binary = '';
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(binary);
}
const mangaFontAssets = new Map();
function readMangaFont(name) {
  const font = globalThis.MangaFlowFonts.find(name);
  if (!font) throw Error('Bilinmeyen manga yazı tipi.');
  if (!mangaFontAssets.has(name)) {
    const loading = (async () => {
      const response = await fetch(chrome.runtime.getURL('assets/fonts/' + font.file));
      if (!response.ok) throw Error('Paketli yazı tipi okunamadı.');
      return base64(new Uint8Array(await response.arrayBuffer()));
    })().catch(error => {
      mangaFontAssets.delete(name);
      throw error;
    });
    mangaFontAssets.set(name, loading);
  }
  return mangaFontAssets.get(name);
}
// Çeviri önbelleği eklentinin kendi kökeninde tutulur; site betikleri bu kayıtları göremez ve değiştiremez.
const translationCache=new globalThis.MangaFlowStore.Cache('mangaflow',indexedDB);
chrome.runtime.onMessage.addListener((m,s,reply)=>{
  if(m?.type!=='translationCache')return false;
  if(s.id!==chrome.runtime.id||!s.tab){reply({ok:false,error:'Önbellek yalnızca eklentinin sayfa betiğinden kullanılabilir.'});return false;}
  globalThis.MangaFlowStore.serveCache(translationCache,m).then(reply,e=>reply({ok:false,error:e?.message||String(e)}));
  return true;
});
chrome.runtime.onMessage.addListener((m,s,reply)=>{if(m.target==='engine')return false;
// Offscreen belgesi uzun OCR sürerken bu mesajı gönderir; mesajın gelmesi servis çalışanını uyanık tutar.
if(m.type==='engineHeartbeat'){if(s.id===chrome.runtime.id&&s.url===chrome.runtime.getURL('offscreen.html'))reply({ok:true});return false;}
if(!['setGlobalEnabled','inject','engine','chromeTranslator','imageData','cancelImage','mangaFont'].includes(m.type))return false;
// İptal, iş açma/kapatma ayarını ya da motor sayfasının açılmasını beklerken de gelebilir. Tutamak bu yüzden istek
// gelir gelmez kaydedilir; yoksa kaydırılıp geçilen görselin OCR'ı boşuna çalışırdı.
const cancelled=['engine','chromeTranslator'].includes(m.type)&&m.op==='cancel'||m.type==='cancelImage';
const controller=new AbortController(),requestId=typeof m.requestId==='string'?m.requestId:null;
if(cancelled)requests.get(requestId)?.abort(new DOMException('İptal edildi','AbortError'));
else if(requestId)requests.set(requestId,controller);
const run=async()=>{
if(m.type==='setGlobalEnabled'){
  if(s.id!==chrome.runtime.id||s.url?.split(/[?#]/)[0]!==chrome.runtime.getURL('popup/popup.html')||typeof m.enabled!=='boolean')throw Error('Geçersiz açma/kapatma isteği.');
  return setGlobalEnabled(m.enabled);
}
if (m.type === 'cancelImage') return {ok: true};
if(m.type==='engine'&&m.op==='cancel'){
  if(!await chrome.offscreen.hasDocument())return {ok:true};
  return chrome.runtime.sendMessage({...m,target:'engine'}).catch(()=>({ok:true}));
}
const signal=await requireEnabled();
if(m.type==='inject'){
  if(s.id!==chrome.runtime.id||s.url?.split(/[?#]/)[0]!==chrome.runtime.getURL('popup/popup.html'))throw Error('Geçersiz etkinleştirme isteği.');
  await inject(m.tabId,m.origin);
  return {ok:true};
}
if(m.type==='mangaFont'){
  if(s.id!==chrome.runtime.id)throw Error('Yetkisiz yazı tipi isteği.');
  const result=await readMangaFont(m.name);signal.throwIfAborted();return {ok:true,result};
}
if (m.type === 'engine' && m.op === 'state') {
  if (!await chrome.offscreen.hasDocument()) return {ok: true, result: 'Motorlar ilk görselde yüklenir'};
  return chrome.runtime.sendMessage({target: 'engine', op: 'state'});
}
if(m.type==='engine'){await ensureEngine(signal);signal.throwIfAborted();controller.signal.throwIfAborted();return chrome.runtime.sendMessage({...m,target:'engine'});}
// Chrome yerleşik çeviri, içerik betiğinde kullanılamazsa eklenti kökenindeki offscreen belgesinde denenir.
if(m.type==='chromeTranslator'){if(!['availability','translate','cancel'].includes(m.op))throw Error('Bilinmeyen Chrome çeviri işlemi');const requestId=typeof m.requestId==='string'&&m.requestId.length<=64?m.requestId:undefined;
if(m.op==='cancel'){if(requestId&&await chrome.offscreen.hasDocument())await chrome.runtime.sendMessage({type:m.type,op:'cancel',requestId,target:'chromeTranslator'}).catch(()=>{});return {ok:true};}
await ensureEngine(signal);signal.throwIfAborted();controller.signal.throwIfAborted();return chrome.runtime.sendMessage({type:m.type,op:m.op,request:m.request,requestId,target:'chromeTranslator'});}
if (m.type === 'imageData') {
  const url = new URL(m.url);
  if (!['https:', 'http:'].includes(url.protocol)) throw Error('Desteklenmeyen görsel adresi');
  // Sayfadaki "https://*/a.png" izin isteğine dönüşmesin: hata metni, menünün izin istediği metinden farklı olmalı.
  if (!globalThis.MangaFlowTranslation.literalHost(url)) throw Error('Görsel adresindeki alan adı geçersiz.');
  const allowed = await chrome.permissions.contains({origins: [url.origin + '/*']});
  if (!allowed) throw Error('Görsel alan adı için erişim izni gerekli: ' + url.origin);
  const download = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(30000)]);
  download.throwIfAborted();
  const response = await fetch(url.href, {credentials: 'omit', signal: download});
  if (!response.ok) throw Error('Görsel HTTP ' + response.status);
  const bytes = await globalThis.MangaFlowTranslation.readLimited(response).catch(error => {
    if (error.tooLarge) controller.abort();
    throw error;
  });
  const mime = globalThis.MangaFlowTranslation.imageMime(response.headers.get('content-type'));
  return {ok: true, result: 'data:' + mime + ';base64,' + base64(bytes)};
}
return null;
};
run().then(reply).catch(e=>reply({ok:false,error:e.message})).finally(()=>{if(requests.get(requestId)===controller)requests.delete(requestId);});return true;});
const READER_ORIGINS='mangaflow.readerOrigins';
// CDN izni yalnızca dosya okumak içindir. Otomatik etkinleşen siteleri
// kullanıcının ayrıca kaydettiği okuma adreslerinden oluştur.
const sitePattern = origin => {
  try {
    const u = new URL(origin);
    if (u.origin!==origin || !['http:','https:'].includes(u.protocol) || !globalThis.MangaFlowTranslation.literalHost(u)) return null;
    return u.protocol+'//'+u.hostname+'/*';
  } catch { return null; }
};
let registration = Promise.resolve();
function register() {
  // onAdded, onInstalled ve storage olayları çakıştığında en son durumu uygula.
  registration = registration.then(async () => {
    const saved=(await chrome.storage.local.get(READER_ORIGINS))[READER_ORIGINS];
    const entries = Array.isArray(saved) ? saved.filter(sitePattern) : [];
    const allowed = [];
    for(const origin of entries) {
      if(await chrome.permissions.contains({origins:[sitePattern(origin)]})) allowed.push(origin);
    }
    const matches=[...new Set(allowed.map(sitePattern))];
    const current=await chrome.scripting.getRegisteredContentScripts({ids:['mangaflow-sites']});
    if(!matches.length) {
      if(current.length) await chrome.scripting.unregisterContentScripts({ids:['mangaflow-sites']});
    } else {
      const spec={id:'mangaflow-sites',matches,js:CONTENT_SCRIPTS,runAt:'document_idle'};
      if(current.length) await chrome.scripting.updateContentScripts([spec]);
      else await chrome.scripting.registerContentScripts([spec]);
    }
    if(Array.isArray(saved) && allowed.length!==saved.length) {
      const again=(await chrome.storage.local.get(READER_ORIGINS))[READER_ORIGINS];
      if(JSON.stringify(again)===JSON.stringify(saved))
        await chrome.storage.local.set({[READER_ORIGINS]:allowed});
    }
  }).catch(error=>console.warn('Okuma siteleri güncellenemedi',error.name));
  return registration;
}
chrome.permissions.onAdded.addListener(()=>void register());
chrome.permissions.onRemoved.addListener(()=>void register());
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==='local'&&changes[READER_ORIGINS]) void register();
});
chrome.runtime.onInstalled.addListener(()=>void register());
// Güncellemeden sonra eski sürümün chrome.storage.local'da bıraktığı anahtarı hemen eklentiye özel depoya taşı.
chrome.runtime.onInstalled.addListener(()=>void claudeKeys.get().catch(()=>{}));
chrome.runtime.onStartup.addListener(()=>void register());
// Chrome, 30 saniye olay ya da eklenti API çağrısı görmeyen servis çalışanını kapatır. Uzun Ollama veya Claude çevirisi
// sürerken her 20 saniyede zararsız bir API çağrısı bu süreyi sıfırlar; son iş bitince durur.
let busyJobs=0,heartbeat=null;
async function keepAlive(work){
  if(busyJobs++===0)heartbeat=setInterval(()=>void chrome.runtime.getPlatformInfo().catch(()=>{}),20000);
  try{return await work;}finally{if(--busyJobs===0){clearInterval(heartbeat);heartbeat=null;}}
}
const ollamaClient=new OllamaClient(),ollamaJobs=new Map();
let hybridLane=Promise.resolve();
chrome.runtime.onMessage.addListener((m,s,reply)=>{
const hybrid=m.type==='hybridRpc'||m.type==='hybridCancel';
if(!hybrid&&!['ollamaRpc','ollamaProbe','ollamaCancel','clearEngineCache'].includes(m.type))return false;
const fromOffscreen=s.url===chrome.runtime.getURL('offscreen.html');
if(s.id!==chrome.runtime.id||(hybrid ? !(fromOffscreen || (s.tab && m.operation==='describe') || (s.tab && m.type==='hybridCancel')) : !(s.url?.startsWith(chrome.runtime.getURL(''))||(m.type==='clearEngineCache'&&s.tab)))){reply({ok:false,error:'Ollama yalnızca eklenti arayüzünden veya yerel motorundan çağrılabilir.'});return false;}
const jobKey=hybrid?'hybrid-'+(fromOffscreen?'engine':s.tab.id)+'-'+m.requestId:m.requestId;
if(m.type==='ollamaCancel'||m.type==='hybridCancel'){ollamaJobs.get(jobKey)?.abort();reply({ok:true});return false;}
// İptal, ayar ve izin okunurken de gelebilir: tutamak hemen kaydedilir.
const controller=new AbortController(),id=jobKey||crypto.randomUUID();ollamaJobs.set(id,controller);
keepAlive((async()=>{if(m.type==='clearEngineCache'){
 if(!s.tab&&s.url?.split(/[?#]/)[0]!==chrome.runtime.getURL('popup/popup.html'))throw Error('Önbellek temizleme yalnızca eklentiden yapılabilir.');
 ollamaClient.clearCache();if(await chrome.offscreen.hasDocument()){const r=await chrome.runtime.sendMessage({target:'engine',op:'clearEngineCache'});if(!r?.ok)throw Error(r?.error||'Yerel motor önbelleği temizlenemedi.');}return {ok:true};
}
const power=await requireEnabled();const raw=(await chrome.storage.local.get('mangaflow.settings'))['mangaflow.settings']||{};
// Popup, Gemma'yı açmadan önce yazılan adresi kaydetmeden sınar. Yalnızca eklenti sayfası bu yolu kullanabilir ve izin yine denetlenir.
const o=globalThis.MangaFlowTranslation.options(m.type==='ollamaProbe'&&typeof m.endpoint==='string'&&!s.tab?{...raw,ollamaEnabled:true,ollamaEndpoint:m.endpoint}:raw);
if(hybrid && o.translationMode!=='hybrid')throw Error('Hibrit mod kapalı.');
if(!o.ollamaEnabled)throw Error('Ollama bağlantısı kapalı; açık onay olmadan bağlantı kurulmaz.');
if(m.options&&(m.options.ollamaEndpoint!==o.ollamaEndpoint||m.options.ollamaModel!==o.ollamaModel))throw Error('Ollama ayarları değişti; işlemi yeniden başlatın.');
const u=new URL(o.ollamaEndpoint);if(!await chrome.permissions.contains({origins:[u.origin+'/*']}))throw Error('Yerel Ollama için eklenti erişim izni verilmedi.');
const signal=AbortSignal.any([power,controller.signal]);
signal.throwIfAborted();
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
const result=m.type==='ollamaProbe'||m.operation==='describe'?await ollamaClient.describe(o,signal):await ollamaClient.translate(m.request,o,signal,m.expected);return {ok:true,result};
})()).then(reply).catch(e=>reply({ok:false,error:e.message||String(e)})).finally(()=>{if(ollamaJobs.get(id)===controller)ollamaJobs.delete(id);});return true;});

// İsteğe bağlı Claude API çevirisi: anahtar yalnızca burada okunur; içerik betiği yalnızca metin ve balon kırpıntılarını gönderir.
// Harcama sayacı: her ücretli yanıtın token sayısı sırayla toplanır; eşzamanlı yanıtlar birbirinin kaydını ezmez.
let usageLane=Promise.resolve();
function updateUsage(next) {
  const pending=usageLane.then(async () => {
    const total=(await chrome.storage.local.get(CLAUDE_USAGE_KEY))[CLAUDE_USAGE_KEY];
    await chrome.storage.local.set({[CLAUDE_USAGE_KEY]:next(total)});
  });
  usageLane=pending.catch(error=>console.warn('Claude harcama sayacı güncellenemedi',error?.name));
  return pending;
}
const activeKeys = new WeakMap();
const claudeClient=new ClaudeClient(undefined,(model,usage)=>void updateUsage(total=>addUsage(total,model,usage)).catch(()=>{})),claudeJobs=new Map();
chrome.runtime.onMessage.addListener((m,s,reply) => {
  if (m.type!=='claudeUsageReset') return false;
  if (s.id!==chrome.runtime.id || s.url?.split(/[?#]/)[0]!==chrome.runtime.getURL('popup/popup.html')) { reply({ok:false,error:'Sayaç yalnızca eklenti penceresinden sıfırlanabilir.'}); return false; }
  updateUsage(()=>emptyUsage()).then(()=>reply({ok:true}),e=>reply({ok:false,error:e.message||String(e)}));
  return true;
});
const CLAUDE_SETTINGS = 'mangaflow.settings';
const claudeContract = globalThis.MangaFlowTranslation;
class ClaudeSetupError extends Error {}

async function claudeSetup(probeKey, probeModel, probe = false) {
  const raw = (await chrome.storage.local.get(CLAUDE_SETTINGS))[CLAUDE_SETTINGS] || {};
  const {translationMode,claudeModel} = claudeContract.options(raw);
  if (!probe && translationMode !== 'claude') throw Error('Claude modu etkin değil.');
  const key = probeKey || await claudeKeys.get();
  if (!key) throw new ClaudeSetupError('Bu eklenti kopyasında Claude API anahtarı kayıtlı değil. API anahtarını girip Kaydet ve sına düğmesine basın.');
  if (!await chrome.permissions.contains({origins:['https://api.anthropic.com/*']}))
    throw new ClaudeSetupError('Claude API için erişim izni verilmedi. Kaydet ve sına düğmesiyle izin verin.');
  return {key, model:probeModel||claudeModel};
}

chrome.storage.onChanged.addListener((changes,area) => {
  if (area !== 'local') return;
  if (changes[CLAUDE_KEY_VERIFIED]) {
    // Doğrulama zamanı aynı anahtar yeniden sınandığında da değişir.
    const pending = [...claudeJobs.values()].filter(job => activeKeys.has(job));
    if (pending.length) void claudeKeys.get().catch(() => undefined).then(current => {
      for (const job of pending) {
        if (activeKeys.get(job) !== current) job.abort(Error('Claude anahtarı değişti.'));
      }
    });
  }
  const change=changes[CLAUDE_SETTINGS];
  if (!change) return;
  let sameEngine;
  try {
    const old=claudeContract.options(change.oldValue), next=claudeContract.options(change.newValue);
    sameEngine=old.translationMode===next.translationMode && old.claudeModel===next.claudeModel;
  } catch {}
  if (!sameEngine) for (const job of claudeJobs.values()) job.abort(Error('Çeviri motoru değişti.'));
});

chrome.runtime.onMessage.addListener((m,s,reply) => {
  if (!['claudeStatus','claudeTranslate','claudeProbe','claudeCancel'].includes(m.type)) return false;
  if (s.id!==chrome.runtime.id) { reply({ok:false,error:'Yetkisiz istek'}); return false; }
  if (m.type==='claudeCancel') { claudeJobs.get(m.requestId)?.abort(); reply({ok:true}); return false; }
  const probe=m.type==='claudeProbe', status=m.type==='claudeStatus';
  const controller=new AbortController(), id=m.requestId||crypto.randomUUID();
  if (!status) claudeJobs.set(id,controller);
  let usedKey;
  keepAlive((async () => {
    const power=await requireEnabled();
    const signal=AbortSignal.any([power,controller.signal]);
    if (probe && s.url?.split(/[?#]/)[0]!==chrome.runtime.getURL('popup/popup.html'))
      throw Error('Claude anahtarı yalnızca eklenti penceresinden sınanabilir.');
    if (!probe && !status && (!s.tab || !await isReader(s.origin))) throw Error('Okuma sitesi etkin değil.');
    const {key,model}=await claudeSetup(probe ? m.key : undefined,probe ? m.model : undefined,probe);
    signal.throwIfAborted();
    if (status) return {ok:true,result:{ready:true,engine:engineFor(model)}};
    if (probe) return {ok:true,result:{model,sample:await claudeClient.probe(key,model,signal)}};
    if (m.expected && m.expected.model!==model) throw Error('Claude modeli değişti; görsel yeniden çevrilecek.');
    const latest=(await chrome.storage.local.get(CLAUDE_SETTINGS))[CLAUDE_SETTINGS] || {};
    const latestOptions=claudeContract.options(latest), memory=claudeContract.memoryOptions(latest);
    if (latestOptions.translationMode!=='claude' || latestOptions.claudeModel!==model)
      throw Error('Claude ayarı değişti; işlem iptal edildi.');
    if (m.memory && (m.memory.chapterMemory!==memory.chapterMemory || m.memory.memoryDepth!==memory.memoryDepth))
      return {ok:false,code:'memoryChanged',memory};
    const request={...m.request,previous:memory.chapterMemory ? claudeContract.dialogue(m.request.previous,memory.memoryDepth) : undefined};
    signal.throwIfAborted();
    activeKeys.set(controller,key);
    if (await claudeKeys.get() !== key) throw Error('Claude anahtarı değişti.');
    signal.throwIfAborted();
    usedKey=key;
    return {ok:true,result:await claudeClient.translate(key,model,request,m.crops||{},signal,async () => (await claudeKeys.get()) === key)};
  })()).then(reply).catch(async e => {
    const error=e.message||String(e);
    const code=e instanceof ClaudeSetupError || e.status===401 || e.status===403 ? 'credential' : undefined;
    if (status) reply({ok:true,result:{ready:false,reason:error,code}});
    else {
      const stale=code && usedKey && await claudeKeys.get().catch(()=>undefined)!==usedKey;
      reply({ok:false,error,code,stale:!!stale});
    }
  }).finally(() => { if (claudeJobs.get(id)===controller) claudeJobs.delete(id); });
  return true;
});
