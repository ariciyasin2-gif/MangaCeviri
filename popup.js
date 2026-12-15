import {CLAUDE_USAGE_KEY,usageSummary} from './claude-usage.js';
import {claudeKeys,CLAUDE_KEY_VERIFIED,LEGACY_CLAUDE_KEY} from './claude-key-store.js';
(function polyfill() {
  const relList = document.createElement("link").relList;
  if (relList && relList.supports && relList.supports("modulepreload")) {
    return;
  }
  for (const link of document.querySelectorAll('link[rel="modulepreload"]')) {
    processPreload(link);
  }
  new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type !== "childList") {
        continue;
      }
      for (const node of mutation.addedNodes) {
        if (node.tagName === "LINK" && node.rel === "modulepreload")
          processPreload(node);
      }
    }
  }).observe(document, { childList: true, subtree: true });
  function getFetchOpts(link) {
    const fetchOpts = {};
    if (link.integrity) fetchOpts.integrity = link.integrity;
    if (link.referrerPolicy) fetchOpts.referrerPolicy = link.referrerPolicy;
    if (link.crossOrigin === "use-credentials")
      fetchOpts.credentials = "include";
    else if (link.crossOrigin === "anonymous") fetchOpts.credentials = "omit";
    else fetchOpts.credentials = "same-origin";
    return fetchOpts;
  }
  function processPreload(link) {
    if (link.ep)
      return;
    link.ep = true;
    const fetchOpts = getFetchOpts(link);
    fetch(link.href, fetchOpts);
  }
})();
const {DEFAULT_SETTINGS,normalizeOverlayFont,sanitizeSettings}=globalThis.MangaFlowTranslation;
const KEY = "mangaflow.settings";
const ENABLED_KEY = "mangaflow.enabled";
async function loadSettings() {
  const r = await chrome.storage.local.get(KEY);
  return sanitizeSettings(r[KEY]);
}
let settingsWrite = Promise.resolve();
function saveSettings(patch) {
  const save = settingsWrite.then(async () => {
    const next = sanitizeSettings({ ...await loadSettings(), ...patch });
    await chrome.storage.local.set({ [KEY]: next });
    return next;
  });
  settingsWrite = save.catch(() => {});
  return save;
}
const $ = (id) => document.getElementById(id);
let tabId;
let timer;
let globalEnabled = null;
let globalBusy = false;
let choosingLocalFont = false;
async function send(msg) {
  if (tabId === void 0) return { ok: false, error: "Sekme bulunamadı" };
  try {
    return await chrome.tabs.sendMessage(tabId, msg);
  } catch {
    return { ok: false, error: "Bu sayfada Manga Çeviri etkin değil" };
  }
}
function render(status) {
  const active = globalEnabled === true && !!status;
  $("badge").hidden = globalEnabled !== true;
  $("badge").textContent = active ? "Bu sayfada açık" : "Bu sayfada kapalı";
  $("badge").classList.toggle("on", active);
  $("controls").hidden = !active;
  $("welcome").hidden = globalEnabled !== true || active;
  if (!active) return;
  const s = status.settings;
  renderTranslationSettings(s);
  renderMemory(status);
  const stats=status.hybridStats;
  $('hybridStats').hidden=s.translationMode!=='hybrid'||!stats;
  if(stats)$('hybridStats').textContent=stats.cached?'Son görsel önbellekten geldi.':
    'Son görsel · OPUS '+(stats.opus||0)+(stats.local?' · Kalıp '+stats.local:'')+(stats.reused?' · Tekrar '+stats.reused:'')+' · Gemma incelemesi '+(stats.selected||0)+' · Güncellenen '+(stats.revised||0);
  $("auto").checked = s.autoTranslate;
  $("showOriginal").checked = s.showOriginal;
  $("matchTextStyle").checked = s.matchTextStyle !== false;
  $("matchTextColor").checked = s.matchTextColor !== false;
  renderOverlayFont(s.overlayFont);
  if (document.activeElement !== $("fontScale")) { $("fontScale").value = String(s.fontScale); showFontScale(s.fontScale); }
  $("profile").value = s.profile;
  $("readingDirection").value = s.readingDirection || "ltr";
  renderProgress(status);
  $("status").textContent = `Görsel: ${status.total} · Kuyrukta: ${status.queued} · İşleniyor: ${status.running} · Tamamlanan: ${status.done} · Başarısız: ${status.failed}
OCR: ${status.ocrEngine}
Çeviri: ${status.translator}
${status.engineState||""}
Son kullanılan motor: ${status.lastEngine||"henüz yok"}
${(status.warnings||[]).join("\n")}`;
  $("status").style.whiteSpace = "pre-line";
  const ul = $("errors");
  ul.replaceChildren(
    ...status.errors.slice(-10).map((e) => {
      const li = document.createElement("li");
      li.textContent = `${new Date(e.time).toLocaleTimeString("tr-TR")} — ${e.message}`;
      return li;
    })
  );
}
function renderOverlayFont(value) {
  if (choosingLocalFont) return;
  const choice = $("overlayFontChoice");
  const input = $("overlayFont");
  const name = normalizeOverlayFont(value);
  const known = name === "@system" || Array.from(choice.querySelector("optgroup").children).some(option => option.value === name);
  const custom = !!name && !known;
  choice.value = custom ? "custom" : name;
  $("overlayFontCustom").hidden = !custom;
  if (document.activeElement !== input) input.value = custom ? name : "";
}
function showFontScale(v) { $("fontScaleValue").textContent = "%" + Math.round(Number(v) * 100); }
const ENGINE_NAMES = { hybrid: "Hibrit", opus: "OPUS-MT", chrome: "Chrome çevirisi", claude: "Claude API", ollama: "TranslateGemma 4B" };
function chip(el, label, value) { const b = document.createElement("b"); b.textContent = value; el.replaceChildren(label + " · ", b); el.title = label + ": " + value; }
// Kart: sayılar, ilerleme çubuğu, motor çipleri ve uyarılar (ayrıntılı metin "Gelişmiş > Teknik durum"da kalır).
function renderProgress(status) {
  const total = status.total || 0, done = status.done || 0, busy = (status.queued || 0) + (status.running || 0);
  $("statDone").textContent = done; $("statQueued").textContent = status.queued || 0; $("statRunning").textContent = status.running || 0; $("statFailed").textContent = status.failed || 0;
  $("statFailed").classList.toggle("has", (status.failed || 0) > 0);
  $("progressBar").style.width = (total ? Math.round(100 * Math.min(1, (done + (status.failed || 0)) / total)) : 0) + "%";
  $("progressBar").parentElement.classList.toggle("busy", busy > 0);
  const details = [status.partial && status.partial + " kısmi", status.failed && status.failed + " hatalı"].filter(Boolean);
  $("progressText").textContent = !total ? "Görsel bekleniyor" :
    [done + "/" + total + " görsel çevrildi", ...details, !busy && done === total && "hazır"].filter(Boolean).join(" · ");
  $("engineStateText").textContent = status.engineState || "";
  chip($("chipOcr"), "OCR", "PaddleOCR");
  const engineId = ENGINE_NAMES[status.lastEngine] ? status.lastEngine : status.settings?.translationMode;
  chip($("chipTr"), "Çeviri", ENGINE_NAMES[engineId] || "—");
  const warnings = (status.warnings || []).filter(Boolean);
  $("warningsText").hidden = !warnings.length; $("warningsText").textContent = warnings.join("\n");
  const n = (status.errors || []).length; $("errorCount").hidden = !n; $("errorCount").textContent = String(n);
  lastErrors = status.errors || [];const missing = missingOrigins(lastErrors);
  $("grantNeeded").hidden = !missing.length;
  if (missing.length) $("grantNeededText").textContent = "Görseller " + missing.map((o) => new URL(o).host).join(", ") + " adresinden geliyor; okumak için izin gerekiyor.";
}
let currentSeries = '', seriesEdited = false, previewRevision = 0;
function renderMemory({settings, series}) {
  const {chapterMemory, memoryDepth} = globalThis.MangaFlowTranslation.memoryOptions(settings);
  $('chapterMemory').checked = chapterMemory;
  $('memoryDepth').value = String(memoryDepth);
  $('memoryDepth').disabled = !chapterMemory;
  const hybrid = settings.translationMode === 'hybrid';
  $('chapterMemory').closest('label').hidden=hybrid;
  $('memoryDepth').closest('label').hidden=hybrid;
  $('chapterMemory').closest('.fold-body').querySelector('.note.info').hidden=hybrid;
  const active = hybrid || (chapterMemory && settings.translationMode === 'claude');
  $('memoryNote').textContent = hybrid ? 'Hibrit mod önceki en fazla üç İngilizce repliği yerel bağlam olarak kullanır. Claude ayarları korunur.' : !chapterMemory ? 'Hafıza kapalı.' : active
    ? 'Yeni çevirilerde en fazla ' + memoryDepth + ' önceki balon kullanılır.'
    : 'Hafıza, Claude seçilince devreye girer.';
  $('clearChapter').disabled = !active;
  $('memoryView').hidden = !active;
  if (!active) { $('memoryView').open=false; $('memoryPairs').replaceChildren(); }
  else if ($('memoryView').open) void showPairs();
  const key = series?.key || '';
  if (key !== currentSeries) {
    currentSeries = key;
    seriesEdited = false;
    $('seriesNote').textContent = '';
  }
  $('seriesName').textContent = key ? 'Seri · ' + series.label : 'Bu sayfada seri tanınamadı. Genel sözlüğü kullanabilirsiniz.';
  $('seriesGlossary').disabled = $('saveSeries').disabled = !key;
  if (!seriesEdited) $('seriesGlossary').value = Object.entries(series?.glossary || {}).map(([a,b])=>a+' = '+b).join('\n');
}
async function showPairs() {
  const token = ++previewRevision;
  if (!$('memoryView').open) return;
  const response = await send({type:'chapterPreview'});
  if (token !== previewRevision || !$('memoryView').open) return;
  const box = $('memoryPairs');
  const rows = (response.pairs || []).map(pair => {
    const p = document.createElement('p'), target = document.createElement('strong');
    target.textContent = pair.tr;
    p.append(pair.en, document.createElement('br'), target);
    return p;
  });
  box.replaceChildren(...(rows.length ? rows : [response.error || 'Henüz doğrulanmış konuşma yok.']));
}
async function saveSeries() {
  const key = currentSeries, value = $('seriesGlossary').value;
  const entries = globalThis.MangaFlowTranslation.glossary(value);
  const problem = globalThis.MangaFlowTranslation.glossaryProblem(value);
  if (problem) { $('seriesNote').textContent = problem + ' Seri sözlüğü kaydedilmedi.'; return; }
  const r = await send({type:'saveSeries',key,glossary:entries});
  if (key !== currentSeries) return;
  if (r.ok) { seriesEdited = $('seriesGlossary').value !== value; render(r.status); }
  $('seriesNote').textContent = r.ok ? (value.trim() ? 'Seri sözlüğü kaydedildi.' : 'Seri sözlüğü temizlendi.') : r.error;
}
// Genel sözlük de seri sözlüğü gibi kaydetmeden önce denetlenir; geçersiz satır artık sessizce atılmaz.
async function saveGlossary() {
  const value = $('glossary').value, problem = globalThis.MangaFlowTranslation.glossaryProblem(value);
  if (problem) { $('glossaryNote').textContent = problem + ' Sözlük kaydedilmedi.'; return; }
  if (await change({glossary:value})) $('glossaryNote').textContent = value.trim() ? 'Sözlük kaydedildi.' : 'Sözlük temizlendi.';
}
async function refresh() {
  if (globalEnabled !== true) {
    render(null);
    return;
  }
  const r = await send({ type: "getStatus" });
  render(r.ok ? r.status : null);
}
function renderGlobalState() {
  const button = $("globalToggle");
  const enabled = globalEnabled === true;
  button.disabled = globalEnabled === null || globalBusy;
  button.setAttribute("aria-pressed", String(enabled));
  button.textContent = globalBusy ? "Bekleyin…" : enabled ? "Kapat" : "Aç";
  let label = "Ayar yükleniyor…";
  if (globalEnabled !== null) label = enabled ? "Tüm sitelerde açık" : "Tüm sitelerde kapalı";
  $("globalState").textContent = label;
  if (!enabled) render(null);
}
async function toggleGlobal() {
  if (globalBusy || globalEnabled === null) return;
  globalBusy = true;
  $("globalError").hidden = true;
  renderGlobalState();
  try {
    const reply = await chrome.runtime.sendMessage({ type: "setGlobalEnabled", enabled: !globalEnabled });
    if (!reply?.ok || typeof reply.enabled !== "boolean") {
      throw Error(reply?.error || "Eklenti yanıt vermedi.");
    }
    globalEnabled = reply.enabled;
    await refresh();
  } catch (error) {
    $("globalError").textContent = `Manga Çeviri ayarı değiştirilemedi. ${error.message}`;
    $("globalError").hidden = false;
  } finally {
    globalBusy = false;
    renderGlobalState();
  }
}
async function change(patch) {
  try {
  const next = await saveSettings(patch);
  const r = await send({ type: "settingsChanged", settings: next });
  render(r.ok ? r.status : null);
  $("settingsNote").hidden=true;return true;
  }catch(e){$("settingsNote").textContent="Ayar kaydedilemedi: "+(e.message||e);$("settingsNote").hidden=false;return false;}
}
async function activate() {
  if (tabId === void 0) return;
  const tab=await chrome.tabs.get(tabId);
  const {origin, protocol, hostname}=new URL(tab.url);
  if(!['http:','https:'].includes(protocol))throw Error('Bu sayfada çeviri etkinleştirilemiyor.');
  const granted = await chrome.permissions.request({ origins: [protocol+'//'+hostname+'/*'] });
  if(granted){const stored=(await chrome.storage.local.get('mangaflow.readerOrigins'))['mangaflow.readerOrigins']||[];if(!stored.includes(origin))await chrome.storage.local.set({'mangaflow.readerOrigins':[...stored,origin]});}
  if (!granted) {
    $("permNote").textContent = "İzin verilmedi. Bu sayfada çeviri başlatılmadı.";
    return;
  }
  const r = await chrome.runtime.sendMessage({ type: "inject", tabId, origin });
  if (!r?.ok) {
    $("permNote").textContent = `Etkinleştirilemedi: ${r?.error ?? "bilinmeyen hata"}`;
    return;
  }
  await new Promise((res) => setTimeout(res, 300));
  const s = await loadSettings();
  await send({ type: "settingsChanged", settings: s });
  await refresh();
}
/** "Görsel alan adı için erişim izni gerekli: <köken>" hatalarından izin istenecek kökenler. */
const grantedOrigins=new Set();
function missingOrigins(errors){const out=new Set();for(const e of errors||[]){const m=/erişim izni gerekli: (https?:\/\/[^\s/]+)/.exec(e.message||'');if(m&&!grantedOrigins.has(m[1]))out.add(m[1]);}return [...out];}
async function grantMissing(){const origins=missingOrigins(lastErrors);if(!origins.length)return;
 const granted=await chrome.permissions.request({origins:origins.map(o=>o+'/*')}).catch(()=>false);
 if(!granted){$('grantNeededText').textContent='İzin verilmedi. Görseller bu sunucudan okunamaz.';return;}
 for(const o of origins)grantedOrigins.add(o);
 const r=await send({type:'translateNow'});render(r.ok?r.status:null);}
let lastErrors=[];
function renderTranslationSettings(s){
 const hybrid=s.translationMode==='hybrid',gemmaOn=s.ollamaEnabled&&(hybrid||s.translationMode==='ollama'),active=document.activeElement;
 $('hybridNote').hidden=!hybrid;
 if(!gemmaBusy){$('translationMode').value=s.translationMode;$('gemmaEnabled').checked=gemmaOn;}
 if(active!==$('ollamaEndpoint'))$('ollamaEndpoint').value=s.ollamaEndpoint;
 if(active!==$('glossary'))$('glossary').value=Object.entries(s.glossary||{}).map(([a,b])=>a+' = '+b).join('\n');
 $('quickPreview').checked=s.quickPreview!==false;$('allowOpusFallback').checked=s.allowOpusFallback;
 $('quickPreview').closest('label').hidden=!gemmaOn||hybrid;
 $('allowOpusFallback').closest('label').hidden=!gemmaOn&&s.translationMode!=='claude';
 $('toggleGemma').disabled=gemmaBusy;
 $('toggleGemma').textContent=gemmaBusy?'Kontrol ediliyor…':gemmaOn?"TranslateGemma'yı kapat":"TranslateGemma'yı aç";
 $('toggleGemma').setAttribute('aria-pressed',String(gemmaOn));
 $('testOllama').disabled=!s.ollamaEnabled;
 const usable=!['unsupported','unavailable'].includes(chromeState);
 $('translationMode').querySelector('[value="chrome"]').disabled=!usable&&s.translationMode!=='chrome';
 // Chrome dil paketi yalnızca Chrome çevirisi kullanılıyorsa (tek başına veya TranslateGemma'nın ön çevirisi olarak) ilgilidir.
 const usesChrome=s.translationMode==='chrome'||gemmaOn&&!hybrid&&s.quickPreview!==false;
 $('chromeNote').hidden=!usesChrome;$('claudeBox').hidden=s.translationMode!=='claude';if(document.activeElement!==$('claudeModel'))$('claudeModel').value=s.claudeModel||'claude-haiku-5-5';$('prepareChrome').disabled=!usable||preparing;$('prepareChrome').hidden=!usesChrome||chromeState==='available';
}
// Chrome yerleşik çeviri: dil paketi indirmesini Chrome yalnızca kullanıcı tıklamasıyla başlatır; bu yüzden düğme açılır penceredir.
const chromeTranslator=globalThis.MangaFlowChrome?new globalThis.MangaFlowChrome.ChromeBuiltinTranslator(globalThis):null;let chromeState='checking',preparing=false;
const CHROME_NOTES={unsupported:'Bu tarayıcıda Chrome yerleşik çeviri (Translator API) yok. Chrome 138 veya daha yeni masaüstü Chrome gerekir; OPUS-MT kullanılır.',unavailable:'Chrome bu cihazda İngilizce→Türkçe yerleşik çeviriyi sunmuyor; OPUS-MT kullanılır.',downloadable:'Türkçe dil paketi henüz indirilmedi. “Chrome çevirisini hazırla” düğmesine tıklayın; indirme bitene kadar OPUS-MT kullanılır.',downloading:'Chrome Türkçe dil paketini indiriyor; bitene kadar OPUS-MT kullanılır.',available:'Chrome yerleşik çeviri hazır. Çeviri bu bilgisayarda yapılır; konuşma metni çeviri sunucusuna gönderilmez.'};
async function updateChromeStatus(){chromeState=chromeTranslator?await chromeTranslator.availability():'unsupported';if(!preparing)$('chromeNote').textContent=CHROME_NOTES[chromeState]||CHROME_NOTES.unavailable;renderTranslationSettings(await loadSettings());return chromeState;}
async function prepareChrome(){if(!chromeTranslator||preparing)return;preparing=true;$('prepareChrome').disabled=true;$('chromeNote').textContent='Chrome dil paketini hazırlıyor… İndirme sürerken bu pencereyi açık tutun.';
 try{const sample=await chromeTranslator.prepare(p=>{$('chromeNote').textContent='Türkçe dil paketi indiriliyor: %'+Math.round(Math.min(1,p)*100);});preparing=false;await updateChromeStatus();$('chromeNote').textContent='Chrome yerleşik çeviri hazır. Deneme: “Hello, my friend!” → “'+sample+'”. Yeni görseller bununla çevrilir.';}
 catch(e){preparing=false;await updateChromeStatus().catch(()=>{});$('chromeNote').textContent='Chrome çevirisi hazırlanamadı: '+(e.message||e)+' OPUS-MT kullanılmaya devam eder.';}}
// TranslateGemma anahtarı: motor ancak Ollama ve model hazırsa değişir; kapatınca önceki motora (Chrome/OPUS) dönülür.
let gemmaBusy=false;
async function toggleGemma(on,mode='ollama'){if(gemmaBusy)return;gemmaBusy=true;$('translationMode').disabled=true;const box=$('gemmaEnabled'),note=$('gemmaNote');box.disabled=true;
 try{
  if(!on){const s=await loadSettings();const mode=['chrome','claude'].includes(s.modeBeforeGemma)?s.modeBeforeGemma:'opus';if(!await change({ollamaEnabled:false,translationMode:mode}))throw Error('Motor ayarı kaydedilemedi.');note.textContent='TranslateGemma kapalı. '+ENGINE_NAMES[mode]+' kullanılıyor.';return;}
  // İzin isteği kullanıcı tıklamasına bağlıdır; öncesinde await olmamalı.
  const endpoint=globalThis.MangaFlowTranslation.options({ollamaEndpoint:$('ollamaEndpoint').value}).ollamaEndpoint;
  if(!await chrome.permissions.request({origins:[endpoint+'/*']}))throw Error('Yerel Ollama izni verilmedi.');
  note.textContent='Ollama ve TranslateGemma kontrol ediliyor…';
  // Sınama ayar kaydetmeden yapılır; başarısız denemede okuyucu sekmeleri sıfırlanmaz.
  const s=await loadSettings();
  const r=await chrome.runtime.sendMessage({type:'ollamaProbe',endpoint});if(!r?.ok)throw Error(r?.error||'Ollama yanıt vermedi.');
  if(!await change({ollamaEnabled:true,ollamaEndpoint:endpoint,translationMode:mode,modeBeforeGemma:['hybrid','ollama'].includes(s.translationMode)?s.modeBeforeGemma:['chrome','claude'].includes(s.translationMode)?s.translationMode:'opus'}))throw Error('Motor ayarı kaydedilemedi.');
  note.textContent=mode==='hybrid'?'Hibrit mod açık. İlk inceleme sırasında TranslateGemma yüklenir.':'TranslateGemma açık. İlk çeviride model belleğe yüklenir; bu biraz sürebilir.';
 }catch(e){note.textContent='TranslateGemma açılamadı: '+(e.message||e)+' Önceki çeviri motoru korunuyor.';}
 finally{gemmaBusy=false;box.disabled=false;$('translationMode').disabled=false;renderTranslationSettings(await loadSettings());}}
// Ollama kapatılınca yalnızca Ollama modu OPUS'a döner; Chrome/OPUS seçimi korunur.
const CLAUDE_ORIGIN='https://api.anthropic.com/*';
async function renderClaudeUsage(){$('claudeUsage').textContent=usageSummary((await chrome.storage.local.get(CLAUDE_USAGE_KEY))[CLAUDE_USAGE_KEY]);}
async function resetClaudeUsage(){const r=await chrome.runtime.sendMessage({type:'claudeUsageReset'}).catch(e=>({ok:false,error:e.message}));if(!r?.ok)$('claudeUsage').textContent=r?.error||'Sayaç sıfırlanamadı.';else await renderClaudeUsage();}
// Anahtar chrome.storage.local'da değil, eklentiye özel depoda durur (claude-key-store.js).
async function renderClaudeKey(){const key=await claudeKeys.get();$('claudeKey').value='';$('claudeKey').placeholder=key?'Kayıtlı: sk-ant-…'+key.slice(-4):'sk-ant-...';$('removeClaude').disabled=!key;return key;}
let probeRevision=0, probing=false;
function cancelProbe() { if (probing) probeRevision++; }
async function saveClaude(){
  if(probing)return;
  const typed=$('claudeKey').value.trim(), model=$('claudeModel').value;
  const note=$('claudeNote'), revision=++probeRevision;
  const current=()=>revision===probeRevision && $('claudeKey').value.trim()===typed &&
    $('claudeModel').value===model && $('translationMode').value==='claude';
  probing=true;
  $('saveClaude').disabled=true;
  try {
    if(typed&&!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(typed)){note.textContent='Bu bir Claude API anahtarına benzemiyor (sk-ant- ile başlamalı).';return;}
    if(!await chrome.permissions.request({origins:[CLAUDE_ORIGIN]})){note.textContent='Claude API için erişim izni verilmedi.';return;}
    await settingsWrite;
    const before=await chrome.storage.local.get([KEY,ENABLED_KEY]),beforeKey=await claudeKeys.get();
    if(!current()||before[ENABLED_KEY]===false)return;
    if(!typed&&!beforeKey){note.textContent='Önce API anahtarını yapıştırın.';return;}
    note.textContent='Claude bağlantısı sınanıyor…';
    const r=await chrome.runtime.sendMessage({type:'claudeProbe',key:typed||undefined,model});
    if(!current())return;
    if(!r?.ok||!r.result?.sample)throw Error(r?.error||'Claude kullanılabilir bir çeviri döndürmedi.');
    const save=settingsWrite.then(async()=>{
      const live=await chrome.storage.local.get([KEY,ENABLED_KEY]);
      if(!current()||live[ENABLED_KEY]===false||await claudeKeys.get()!==beforeKey||
          JSON.stringify(live[KEY])!==JSON.stringify(before[KEY]))return;
      const next=sanitizeSettings({...live[KEY],translationMode:'claude',ollamaEnabled:false,claudeModel:r.result.model});
      if(typed)await claudeKeys.set(typed);
      await chrome.storage.local.set({[CLAUDE_KEY_VERIFIED]:Date.now(),[KEY]:next});
      return next;
    });
    settingsWrite=save.catch(()=>{});
    const next=await save;
    if(!next)return;
    await renderClaudeKey();
    const sent=await send({type:'settingsChanged',settings:next});
    render(sent.ok?sent.status:null);
    note.textContent='Claude hazır ('+r.result.model+'). Deneme sonucu “'+r.result.sample+'”. Yeni görseller Claude ile çevrilir.';
  } catch(e){if(current())note.textContent='Bağlantı doğrulanamadı, kayıtlı anahtar korunuyor. '+e.message;}
  finally{
    if(note.textContent==='Claude bağlantısı sınanıyor…')note.textContent='Ayarlar değiştiği için sınama sonucu kullanılmadı.';
    probing=false;
    $('saveClaude').disabled=false;
  }
}
// Anahtar silinince yalnızca Claude modu OPUS'a döner; hibrit, Gemma veya Chrome seçimi korunur.
async function removeClaude(){cancelProbe();await claudeKeys.remove();await renderClaudeKey();const s=await loadSettings();if(s.translationMode==='claude'){await change({translationMode:'opus'});$('claudeNote').textContent='Anahtar silindi; OPUS-MT kullanılıyor.';}else $('claudeNote').textContent='Anahtar silindi. Çeviri motorun değişmedi.';}
async function modeWithoutOllama(){const m=(await loadSettings()).translationMode;return ['ollama','hybrid'].includes(m)?'opus':m;}
async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab?.id;
  $("globalToggle").addEventListener("click", () => void toggleGlobal());
  for(const id of ['translationMode','claudeModel','gemmaEnabled'])$(id).addEventListener('change',cancelProbe);
  $('claudeKey').addEventListener('input',cancelProbe);
  chrome.storage.onChanged.addListener((changes, area) => {
    if(area==='local'&&(changes[LEGACY_CLAUDE_KEY]||changes[CLAUDE_KEY_VERIFIED]||changes[KEY]||changes[ENABLED_KEY]))cancelProbe();
    if (area !== "local" || !changes[ENABLED_KEY]) return;
    globalEnabled = changes[ENABLED_KEY].newValue !== false;
    renderGlobalState();
    void refresh();
  });
  try {
    globalEnabled = (await chrome.storage.local.get(ENABLED_KEY))[ENABLED_KEY] !== false;
    renderGlobalState();
  } catch {
    $("globalState").textContent = "Genel ayar okunamadı";
    $("globalError").textContent = "Manga Çeviri penceresini yeniden açıp deneyin.";
    $("globalError").hidden = false;
  }
  $("activate").addEventListener("click", () => void activate().catch(e=>{$("permNote").textContent=e.message;}));
  $("translateNow").addEventListener("click", async () => {
    const r = await send({ type: "translateNow" });
    render(r.ok ? r.status : null);
  });
  $("auto").addEventListener("change", (e) => void change({ autoTranslate: e.target.checked }));
  $("showOriginal").addEventListener("change", (e) => void change({ showOriginal: e.target.checked }));
  $("fontScale").addEventListener("input", (e) => showFontScale(e.target.value));
  $("fontScale").addEventListener("change", (e) => void change({ fontScale: Number(e.target.value) }));
  $("matchTextStyle").addEventListener("change", (e) => void change({ matchTextStyle: e.target.checked }));
  $("matchTextColor").addEventListener("change", (e) => void change({ matchTextColor: e.target.checked }));
  $("overlayFontChoice").addEventListener("change", (e) => {
    const overlayFont = e.target.value;
    choosingLocalFont = overlayFont === "custom";
    if (choosingLocalFont) {
      $("overlayFontCustom").hidden = false;
      $("overlayFont").focus();
    } else {
      $("overlayFontCustom").hidden = true;
      $("overlayFont").value = "";
      void change({ overlayFont });
    }
  });
  $("overlayFont").addEventListener("change", (e) => {
    const overlayFont = normalizeOverlayFont(e.target.value);
    e.target.value = overlayFont;
    choosingLocalFont = false;
    void change({ overlayFont });
  });
  $("overlayFont").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      e.target.blur();
    }
  });
  $("profile").addEventListener("change", (e) => void change({ profile: e.target.value }));
  $("readingDirection").addEventListener("change", (e) => void change({ readingDirection: e.target.value }));
  $("clearCache").addEventListener("click", async () => {
    const r = await send({ type: "clearCache" });
    render(r.ok ? r.status : null);
  });
  $('clearCorrections').addEventListener('click',async()=>{const r=await send({type:'clearCorrections'});$('correctionNote').textContent=r.ok?'Elle düzeltilen çeviriler silindi.':(r.error||'Düzeltmeler silinemedi.');});
  $('deactivate').addEventListener('click',async()=>{await send({type:'deactivate'});await refresh();});
  $('grantImageOrigin').addEventListener('click',async()=>{try{const u=new URL($('imageOrigin').value);if(!['http:','https:'].includes(u.protocol))throw Error('HTTP veya HTTPS adresi girin');const granted=await chrome.permissions.request({origins:[u.origin+'/*']});$('imageOriginNote').textContent=granted?'İzin verildi. Geçerli sayfayı çevir düğmesiyle yeniden deneyin.':'İzin verilmedi.';}catch(e){$('imageOriginNote').textContent=e instanceof TypeError?'Geçerli bir adres girin (https:// ile başlamalı).':e.message;}});
  $('extensionOrigin').textContent='chrome-extension://'+chrome.runtime.id;
  // TranslateGemma menüden seçilirse anahtarla aynı kontrolden geçer (Ollama ve model hazır mı).
  $('translationMode').addEventListener('change',e=>{if(['ollama','hybrid'].includes(e.target.value))void toggleGemma(true,e.target.value);else{$('gemmaNote').textContent='TranslateGemma kapalı. '+ENGINE_NAMES[e.target.value]+' kullanılıyor.';void change({translationMode:e.target.value,ollamaEnabled:false});}});
  $('allowOpusFallback').addEventListener('change',e=>void change({allowOpusFallback:e.target.checked}));
  $('ollamaEndpoint').addEventListener('change',async()=>{if(await change({ollamaEndpoint:$('ollamaEndpoint').value,ollamaEnabled:false,translationMode:await modeWithoutOllama()}))$('ollamaNote').textContent='Adres değişti. TranslateGemma anahtarını yeniden açın.';});
  $('testOllama').addEventListener('click',async()=>{try{const r=await chrome.runtime.sendMessage({type:'ollamaProbe'});$('ollamaNote').textContent=r.ok?'Ollama hazır: '+r.result.model+' / '+r.result.version.slice(0,12):r.error;}catch(e){$('ollamaNote').textContent=e.message;}});
  $('chapterMemory').addEventListener('change',e=>void change({chapterMemory:e.target.checked}));
  $('memoryDepth').addEventListener('change',e=>void change({memoryDepth:Number(e.target.value)}));
  $('memoryView').addEventListener('toggle',()=>void showPairs());
  $('clearChapter').addEventListener('click',async()=>{
    const r = await send({type:'clearChapter'});
    $('memoryView').open = true;
    if (r.ok) await showPairs();
    else $('memoryPairs').textContent = r.error;
  });
  $('seriesGlossary').addEventListener('input',()=>{seriesEdited=true;$('seriesNote').textContent='';});
  $('saveSeries').addEventListener('click',()=>void saveSeries());
  $('saveTranslationContext').addEventListener('click',()=>void saveGlossary());
  $('glossary').addEventListener('input',()=>{$('glossaryNote').textContent='';});
  $('quickPreview').addEventListener('change',e=>void change({quickPreview:e.target.checked}));
  $('gemmaEnabled').addEventListener('change',e=>void toggleGemma(e.target.checked));
  $('toggleGemma').addEventListener('click',()=>void toggleGemma(!$('gemmaEnabled').checked));
  $('saveClaude').addEventListener('click',()=>void saveClaude());$('removeClaude').addEventListener('click',()=>void removeClaude());
  $('claudeModel').addEventListener('change',e=>void change({claudeModel:e.target.value}));void renderClaudeKey();
  $('resetClaudeUsage').addEventListener('click',()=>void resetClaudeUsage());void renderClaudeUsage();
  chrome.storage.onChanged.addListener((changes,area)=>{if(area==='local'&&changes[CLAUDE_USAGE_KEY])void renderClaudeUsage();});
  $('prepareChrome').addEventListener('click',()=>void prepareChrome());
  $('grantNeededBtn').addEventListener('click',()=>void grantMissing());
  renderTranslationSettings(await loadSettings());void updateChromeStatus().catch(()=>{});
  await refresh();
  let ticks=0;timer = window.setInterval(() => {void refresh();if(++ticks%3===0&&chromeState==='downloading'&&!preparing)void updateChromeStatus().catch(()=>{});}, 1e3);
  window.addEventListener("unload", () => timer && clearInterval(timer));
}
void init().catch(e=>{$('permNote').hidden=false;$('permNote').textContent=e.message;});


