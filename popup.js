import {CLAUDE_USAGE_KEY,usageSummary} from './claude-usage.js';
import {claudeKeys,CLAUDE_KEY_VERIFIED,LEGACY_CLAUDE_KEY} from './claude-key-store.js';
const Contract = globalThis.MangaFlowTranslation;
const {DEFAULT_SETTINGS, normalizeOverlayFont, sanitizeSettings} = Contract;
const KEY = "mangaflow.settings";
const ENABLED_KEY = "mangaflow.enabled";
const READER_ORIGINS = "mangaflow.readerOrigins";
// Açık kalan bölüm yalnızca bu pencerenin işidir; öteki bağlamların okuduğu ayarlara yazılmaz.
const SECTION_KEY = "mangaceviri.popup.section";
const CLAUDE_ORIGIN = "https://api.anthropic.com/*";
const ENGINE_NAMES = { hybrid: "Hibrit", opus: "OPUS-MT", chrome: "Chrome çevirisi", claude: "Claude", ollama: "TranslateGemma" };
const MODEL_NAMES = { "claude-haiku-5-5": "Haiku 5.5", "claude-sonnet-5-5": "Sonnet 5.5", "claude-opus-5-5": "Opus 5.5" };
const GEMMA_MODES = ["ollama", "hybrid"];

const $ = (id) => document.getElementById(id);
// Pencere saniyede bir yenilenir. Yalnızca değişen değer yazılır: seçili metin, açık menü ve ekran okuyucu rahatsız edilmez.
function setText(id, text) { const el = $(id); if (el.textContent !== text) el.textContent = text; }
function setValue(id, value) { const el = $(id); if (el.value !== value) el.value = value; }
function show(id, visible) { const el = $(id); if (el.hidden === visible) el.hidden = !visible; }
function disable(id, off) { const el = $(id); if (el.disabled !== off) el.disabled = off; }
function showRow(id, visible) { const row = $(id).closest("label"); if (row.hidden === visible) row.hidden = !visible; }
function showNote(id, text) { setText(id, text); show(id, !!text); }

let tabId, tabUrl;
let globalEnabled = null, globalBusy = false;
let page = null;                 // Etkin sayfanın son durumu; sayfa etkin değilse null.
let saved = sanitizeSettings();  // Kayıtlı ayarların son görülen hali.
let ready = false;               // İlk durum gelene kadar "etkin değil" denmez.
let pendingChanges = 0, epoch = 0;
let choosingLocalFont = false;

async function loadSettings() {
  const raw = (await chrome.storage.local.get(KEY))[KEY];
  try { return sanitizeSettings(raw); }
  // Bozuk Ollama adresi bütün pencereyi kilitlemesin: yalnızca adres ve ona bağlı motor varsayılana döner.
  catch { return sanitizeSettings({ ...raw, ollamaEndpoint: undefined, ollamaEnabled: false, translationMode: GEMMA_MODES.includes(raw.translationMode) ? "opus" : raw.translationMode }); }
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
// unreachable: sayfada içerik betiği yok. Betik varken gelen hata bundan ayrılır; yoksa hata gösterilmeden denetimler kaybolur.
async function send(msg) {
  if (tabId === void 0) return { ok: false, unreachable: true, error: "Sekme bulunamadı" };
  try {
    return await chrome.tabs.sendMessage(tabId, msg) ?? { ok: false, error: "Sayfa bu isteği yanıtlamadı. Sayfayı yenileyip yeniden deneyin." };
  } catch {
    return { ok: false, unreachable: true, error: "Bu sayfada Manga Çeviri etkin değil" };
  }
}
function showReply(r) {
  if (r.ok && r.status) render(r.status);
  else if (r.unreachable) render(null);
  showNote("actionNote", r.ok || r.unreachable ? "" : "İşlem tamamlanamadı. " + r.error);
}

/* Sayfa durumu */
function render(status) {
  page = globalEnabled === true && status ? status : null;
  if (page?.settings) saved = { ...DEFAULT_SETTINGS, ...page.settings };
  renderPage();
  if (globalEnabled !== true) return;
  renderSettings();
  if (!page) return;
  renderSeries(page.series);
  renderMemory();
  const stats = page.hybridStats;
  show("hybridStats", saved.translationMode === "hybrid" && selectedMode() === "hybrid" && !!stats);
  if (stats) setText("hybridStats", stats.cached ? "Son görsel önbellekten geldi." :
    "Son görselde " + [
      "OPUS " + (stats.opus || 0), stats.local && "kalıp " + stats.local, stats.reused && "tekrar " + stats.reused,
      "Gemma incelemesi " + (stats.selected || 0), "güncellenen " + (stats.revised || 0)
    ].filter(Boolean).join(", ") + ".");
  setText("status", [
    `Görsel ${page.total}, sırada ${page.queued}, işleniyor ${page.running}`,
    `Tamamlanan ${page.done}, kısmi ${page.partial || 0}, başarısız ${page.failed}`,
    `OCR: ${page.ocrEngine}`, `Çeviri: ${page.translator}`, page.engineState && `Motor: ${page.engineState}`,
    `Son kullanılan motor: ${ENGINE_NAMES[page.lastEngine] || page.lastEngine || "henüz yok"}`
  ].filter(Boolean).join("\n"));
  renderErrors(page.errors || []);
}
let shownErrors = "";
function renderErrors(errors) {
  const last = errors.slice(-10), key = JSON.stringify(last.map((e) => [e.time, e.message]));
  show("errorCount", errors.length > 0);
  setText("errorCount", errors.length + " hata");
  if (key === shownErrors) return;
  shownErrors = key;
  show("errors", last.length > 0);
  $("errors").replaceChildren(...last.map((e) => {
    const li = document.createElement("li");
    li.textContent = `${new Date(e.time).toLocaleTimeString("tr-TR")} ${e.message}`;
    return li;
  }));
}
const pageSupported = () => {
  if (!tabUrl) return true;
  try {
    const { protocol, hostname } = new URL(tabUrl);
    return ["http:", "https:"].includes(protocol) && hostname !== "chromewebstore.google.com";
  } catch { return false; }
};
/** Balonun söyleyeceği tek cümle: önce kullanıcıdan iş isteyen durumlar, sonra ilerleme. */
function describePage() {
  if (globalEnabled === null || (globalEnabled && !ready)) return ["loading", "Yükleniyor…", ""];
  if (!globalEnabled) return ["off", "Manga Çeviri kapalı", "Hiçbir sitede çeviri yapılmıyor."];
  if (!page) return pageSupported()
    ? ["asleep", "Bu sayfayı Türkçe okuyun", "Manga Çeviri bu sayfada henüz etkin değil."]
    : ["unsupported", "Bu sayfa çevrilemez", "Bir manga sayfası açıp yeniden deneyin."];
  const { total = 0, done = 0, partial = 0, failed = 0 } = page;
  const missing = missingOrigins(page.errors), left = total - done - partial - failed;
  if (missing.length) return ["permission", "Görseller için izin gerekiyor", "Görseller " + missing.map((o) => new URL(o).host).join(", ") + " adresinden geliyor."];
  if (page.queued || page.running) return ["working", "Çevriliyor…", "Beklerken okumaya devam edebilirsiniz."];
  if (!total) return ["idle", "Görsel bekleniyor", "Bu sayfada henüz manga görseli bulunamadı."];
  if (failed) return ["error", failed + " görsel çevrilemedi", page.errors?.at(-1)?.message || "Düğmeyle yeniden deneyebilirsiniz."];
  if (partial) return ["partial", partial + " görselde eksik var", "Düğmeyle yeniden deneyebilirsiniz."];
  if (saved.showOriginal) return ["idle", "Orijinal sayfa gösteriliyor", "Çeviriler gizli."];
  if (!left) return ["done", "Sayfa hazır", "Bütün görseller çevrildi."];
  if (saved.autoTranslate) return ["idle", done ? "Buraya kadar hazır" : "Çeviriye hazır", "Kaydırdıkça sıradaki görseller çevrilir."];
  return ["idle", "Çeviriye hazır", "Otomatik çeviri kapalı. Başlatmak için düğmeye basın."];
}
function renderPage() {
  const [state, title, text] = describePage();
  if ($("panel").dataset.state !== state) $("panel").dataset.state = state;
  setText("panelTitle", title);
  setText("panelText", text);
  show("off", state === "off");
  show("welcome", state === "asleep");
  show("pageActions", !!page);
  show("deactivate", !!page);
  show("pageProgress", !!page && page.total > 0);
  show("controls", globalEnabled === true && ready);
  for (const id of ["seriesBox", "diagnostics", "cleanup"]) show(id, !!page);
  const paid = saved.translationMode === "claude";
  show("offCost", paid && saved.autoTranslate);
  show("activateCost", paid && saved.autoTranslate);
  if (!page) return;
  renderProgress(page);
}
function renderProgress(status) {
  const total = status.total || 0, busy = status.queued || status.running;
  // Başarısız görsel ilerleme sayılmaz: başarılı, kısmi ve hatalı parçalar ayrı renkte durur.
  for (const [id, n] of [["barDone", status.done], ["barPartial", status.partial], ["barFailed", status.failed]]) {
    const width = (total ? Math.min(100, 100 * (n || 0) / total) : 0) + "%";
    if ($(id).style.width !== width) $(id).style.width = width;
  }
  setText("progressText", !total ? "Görsel bekleniyor" : [
    (status.done || 0) + "/" + total + " görsel çevrildi", status.partial && status.partial + " kısmi", status.failed && status.failed + " hatalı"
  ].filter(Boolean).join(", "));
  setText("engineStateText", busy ? status.engineState || "" : "");
  // Balon eksikleri zaten söylüyor; aynı uyarı altında bir daha yazılmaz.
  showNote("warningsText", (status.warnings || []).filter((w) => w && !(status.partial && w.startsWith("Bazı balonlar çevrilemedi"))).join("\n"));
  lastErrors = status.errors || [];
  const missing = missingOrigins(lastErrors);
  if (!missing.length) grantDenied = false;
  show("grantNeeded", missing.length > 0);
  setText("grantNeededText", grantDenied ? "İzin verilmedi. Görseller bu sunucudan okunamaz." : "İzin yalnızca görselleri okumak için kullanılır.");
  $("translateNow").classList.toggle("primary", !missing.length);
}

/* Ayarlar */
let draftMode = null, draftModel = null, endpointEdited = false, engineBusy = false, claudeKeySaved = false, claudeUsed = false;
const selectedMode = () => draftMode ?? saved.translationMode;
function countTerms(glossary) { return Object.keys(glossary || {}).length; }
function renderSettings() {
  // Kayıt sürerken eski ayarla çizmek kullanıcının yeni seçimini geri alır.
  if (pendingChanges) return;
  const s = saved;
  $("auto").checked = s.autoTranslate;
  $("showOriginal").checked = s.showOriginal;
  $("matchTextStyle").checked = s.matchTextStyle !== false;
  $("matchTextColor").checked = s.matchTextColor !== false;
  renderOverlayFont(s.overlayFont);
  if (document.activeElement !== $("fontScale")) { setValue("fontScale", String(s.fontScale)); showFontScale(s.fontScale); }
  setValue("profile", s.profile);
  setValue("readingDirection", s.readingDirection || "ltr");
  if (document.activeElement !== $("glossary") && !glossaryEdited) setValue("glossary", glossaryText(s.glossary));
  const paid = s.translationMode === "claude";
  setText("autoHint", paid ? "Kaydırdıkça her görseli ücretli çevirir" : "Kaydırdıkça görselleri çevirir");
  for (const id of ["translateCost", "directionCost", "glossaryCost"]) show(id, paid);
  setText("hintReading", s.readingDirection === "rtl" ? "Sağdan sola" : "Soldan sağa");
  setText("hintTranslation", ENGINE_NAMES[s.translationMode] + (paid ? ", ücretli" : ""));
  const terms = countTerms(s.glossary) + countTerms(page?.series?.glossary);
  setText("hintGlossary", terms ? terms + " terim" : "Boş");
  renderEngine();
}
/** Ücretli veya kurulum isteyen motor seçilince önce koşulları gösterilir; motor ancak düğmeyle değişir. */
function enginePending() {
  const mode = selectedMode(), s = saved;
  if (mode === "claude") return s.translationMode !== "claude" || (draftModel ?? s.claudeModel) !== s.claudeModel;
  if (GEMMA_MODES.includes(mode)) return s.translationMode !== mode || !s.ollamaEnabled || endpointEdited;
  return false;
}
function renderEngine() {
  const s = saved, mode = selectedMode(), gemma = GEMMA_MODES.includes(mode), claude = mode === "claude", pending = enginePending();
  setValue("translationMode", mode);
  setValue("claudeModel", draftModel ?? s.claudeModel);
  if (!endpointEdited) setValue("ollamaEndpoint", s.ollamaEndpoint);
  $("quickPreview").checked = s.quickPreview !== false;
  $("allowOpusFallback").checked = s.allowOpusFallback;
  show("opusNote", mode === "opus");
  show("hybridNote", mode === "hybrid");
  show("ollamaIntro", mode === "ollama");
  if (mode !== "hybrid") show("hybridStats", false);
  show("claudeBox", claude); show("claudeKeyBox", claude); show("claudeUsageBox", claude && claudeUsed);
  // Koşullar seçim anında vurguludur; onaydan sonra sade durur.
  $("claudeFacts").classList.toggle("calm", s.translationMode === "claude" && !pending);
  show("memoryFact", s.chapterMemory === true);
  show("removeClaude", claudeKeySaved && !document.querySelector("#removeClaude + .confirm"));
  show("gemmaBox", gemma);
  showRow("quickPreview", mode === "ollama");
  showRow("allowOpusFallback", gemma || claude);
  disable("testOllama", !s.ollamaEnabled || endpointEdited);
  const waiting = !pending ? "" : claude
    ? claudeKeySaved ? "Onaylayana kadar Claude’a yeni istek gönderilmez." : "Claude için önce API anahtarı gerekir."
    : "Geçmek için aşağıdaki düğmeyi kullanın.";
  const current = s.translationMode === "claude" ? "Claude " + MODEL_NAMES[s.claudeModel] : ENGINE_NAMES[s.translationMode];
  showNote("engineCurrent", !pending ? "" : s.translationMode === mode && gemma && !s.ollamaEnabled
    ? ENGINE_NAMES[mode] + " seçili ama Ollama bağlantısı kapalı." : claude && s.translationMode === "claude"
    ? "Şu an " + current + " kullanılıyor. Yeni model onayınızı bekliyor." : "Şu an " + current + " kullanılıyor. " + waiting);
  show("applyEngine", pending && (!claude || claudeKeySaved));
  disable("applyEngine", engineBusy);
  // Ücret uyarısı yalnızca Claude düğmesinde okunur.
  if (claude !== $("applyEngine").hasAttribute("aria-describedby")) {
    if (claude) $("applyEngine").setAttribute("aria-describedby", "claudeFacts");
    else $("applyEngine").removeAttribute("aria-describedby");
  }
  setText("applyEngine", engineBusy ? "Kontrol ediliyor…" : claude
    ? s.translationMode === "claude" ? "Ücretli çeviride " + MODEL_NAMES[$("claudeModel").value] + " kullan" : "Ücretli Claude çevirisine geç"
    : s.translationMode === mode ? "Ollama’ya bağlan" : ENGINE_NAMES[mode] + (mode === "hybrid" ? " moda geç" : " motoruna geç"));
  // Chrome dil paketi yalnızca Chrome çevirisi kullanılıyorsa (tek başına veya TranslateGemma'nın ön çevirisi olarak) ilgilidir.
  const usable = !["unsupported", "unavailable"].includes(chromeState);
  const usesChrome = mode === "chrome" || (mode === "ollama" && s.quickPreview !== false);
  const chromeOption = $("translationMode").querySelector('[value="chrome"]'), blocked = !usable && s.translationMode !== "chrome";
  if (chromeOption.disabled !== blocked) chromeOption.disabled = blocked;
  show("chromeNote", usesChrome);
  show("prepareChrome", usesChrome && chromeState !== "available");
  disable("prepareChrome", !usable || preparing);
  renderMemory();
}
function renderOverlayFont(value) {
  if (choosingLocalFont) return;
  const choice = $("overlayFontChoice"), name = normalizeOverlayFont(value);
  const known = name === "@system" || Array.from(choice.querySelector("optgroup").children).some((option) => option.value === name);
  const custom = !!name && !known;
  setValue("overlayFontChoice", custom ? "custom" : name);
  show("overlayFontCustom", custom);
  if (document.activeElement !== $("overlayFont")) setValue("overlayFont", custom ? name : "");
}
function showFontScale(v) { setText("fontScaleValue", "%" + Math.round(Number(v) * 100)); }
async function change(patch) {
  pendingChanges++; epoch++;
  let reply;
  try {
    const next = await saveSettings(patch);
    saved = next;
    reply = await send({ type: "settingsChanged", settings: next });
    showNote("settingsNote", reply.ok || reply.unreachable ? "" : "Ayar kaydedildi ama sayfaya uygulanamadı: " + reply.error);
    return true;
  } catch (e) {
    showNote("settingsNote", "Ayar kaydedilemedi: " + (e.message || e));
    return false;
  } finally {
    pendingChanges--; epoch++;
    if (reply?.ok && reply.status) render(reply.status);
    else if (reply?.unreachable) render(null);
    else renderSettings();
  }
}

/* Bölüm hafızası */
let previewRevision = 0, shownPairs = "";
function renderMemory() {
  const { chapterMemory, memoryDepth } = Contract.memoryOptions(saved), mode = selectedMode(), hybrid = mode === "hybrid";
  show("memoryBox", (hybrid || mode === "claude") && saved.translationMode === mode);
  $("chapterMemory").checked = chapterMemory;
  setValue("memoryDepth", String(memoryDepth));
  showRow("chapterMemory", !hybrid);
  showRow("memoryDepth", !hybrid && chapterMemory);
  setText("memoryNote", hybrid ? "Hibrit mod gerektiğinde önceki en fazla üç İngilizce repliği bu bilgisayarda bağlam olarak kullanır."
    : chapterMemory ? "Bölüm değişince geçmiş sıfırlanır." : "Kapalı. Her görsel tek başına çevrilir.");
  // Önizleme ve temizleme, o motor sayfada gerçekten çalışıyorken anlamlıdır.
  const active = !!page && saved.translationMode === mode && (hybrid || chapterMemory);
  show("clearChapter", active);
  show("memoryView", active);
  if (!active) { $("memoryView").open = false; $("memoryPairs").replaceChildren(); shownPairs = ""; }
  else if ($("memoryView").open) void showPairs();
}
async function showPairs() {
  const token = ++previewRevision;
  if (!$("memoryView").open) return;
  const response = await send({ type: "chapterPreview" });
  if (token !== previewRevision || !$("memoryView").open) return;
  const pairs = response.pairs || [], key = JSON.stringify([pairs, response.error]);
  if (key === shownPairs) return;
  shownPairs = key;
  const rows = pairs.map((pair) => {
    const p = document.createElement("p"), target = document.createElement("strong");
    target.textContent = pair.tr;
    p.append(pair.en, document.createElement("br"), target);
    return p;
  });
  $("memoryPairs").replaceChildren(...(rows.length ? rows : [response.error || "Henüz doğrulanmış konuşma yok."]));
}
async function clearChapter() {
  const r = await send({ type: "clearChapter" });
  $("memoryView").open = true;
  if (r.ok) await showPairs();
  else { shownPairs = ""; $("memoryPairs").textContent = r.error; }
}

/* Sözlükler: kaydedilmemiş metin yenilemede korunur. */
let currentSeries = "", seriesEdited = false, glossaryEdited = false;
const glossaryText = (terms) => Object.entries(terms || {}).map(([a, b]) => a + " = " + b).join("\n");
function renderSeries(series) {
  const key = series?.key || "";
  if (key !== currentSeries) {
    currentSeries = key;
    seriesEdited = false;
    setText("seriesNote", "");
  }
  setText("seriesName", key ? "Seri: " + series.label : "Bu sayfada seri tanınamadı. Genel sözlüğü kullanabilirsiniz.");
  for (const id of ["seriesGlossary", "saveSeries"]) disable(id, !key);
  if (!seriesEdited) setValue("seriesGlossary", glossaryText(series?.glossary));
}
async function saveSeries() {
  const key = currentSeries, value = $("seriesGlossary").value;
  const problem = Contract.glossaryProblem(value);
  if (problem) { setText("seriesNote", problem + " Seri sözlüğü kaydedilmedi."); return; }
  const r = await send({ type: "saveSeries", key, glossary: Contract.glossary(value) });
  if (key !== currentSeries) return;
  if (r.ok) { seriesEdited = $("seriesGlossary").value !== value; epoch++; render(r.status); }
  setText("seriesNote", r.ok ? (value.trim() ? "Seri sözlüğü kaydedildi." : "Seri sözlüğü temizlendi.") : r.error);
}
// Genel sözlük de seri sözlüğü gibi kaydetmeden önce denetlenir; geçersiz satır artık sessizce atılmaz.
async function saveGlossary() {
  const value = $("glossary").value, problem = Contract.glossaryProblem(value);
  if (problem) { setText("glossaryNote", problem + " Sözlük kaydedilmedi."); return; }
  if (!await change({ glossary: value })) return;
  glossaryEdited = $("glossary").value !== value;
  setText("glossaryNote", value.trim() ? "Sözlük kaydedildi." : "Sözlük temizlendi.");
}

/* Yenileme: iş sürerken saniyede bir, boştayken seyrek. Önceki yanıt gelmeden yenisi sorulmaz. */
async function refresh() {
  if (globalEnabled !== true) { render(null); return; }
  const asked = epoch, r = await send({ type: "getStatus" });
  if (!r.ok) {
    const settings = await loadSettings();
    if (r.unreachable && tabId !== void 0) tabUrl = (await chrome.tabs.get(tabId).catch(() => null))?.url || tabUrl;
    if (asked === epoch) saved = settings;
  }
  // Yanıt beklenirken ayar değiştiyse elimizdeki durum eskidir; sonraki yenileme doğrusunu getirir.
  if (asked !== epoch) return;
  ready = true;
  render(r.ok ? r.status : null);
}
/** İçerik betiği başlayıp dinlemeye geçene kadar kısa süre beklenir; yoksa etkin sayfa bir süre "etkin değil" görünür. */
async function waitForPage() {
  for (let i = 0; i < 10 && !page && globalEnabled; i++) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    await refresh();
  }
}
async function poll() {
  try {
    await refresh();
    if (chromeState === "downloading" && !preparing) await updateChromeStatus();
  } catch {}
  window.setTimeout(poll, page?.queued || page?.running ? 1000 : 2500);
}

/* Genel açma ve kapatma */
function renderGlobalState() {
  const button = $("globalToggle"), enabled = globalEnabled === true;
  button.disabled = $("globalOn").disabled = globalEnabled === null || globalBusy;
  button.setAttribute("aria-pressed", String(enabled));
  if (globalEnabled !== null) setText("globalState", globalBusy ? "Bekleyin…" : enabled ? "Tüm sitelerde açık" : "Tüm sitelerde kapalı");
  if (enabled) renderPage(); else render(null);
}
async function toggleGlobal() {
  if (globalBusy || globalEnabled === null) return;
  globalBusy = true;
  show("globalError", false);
  renderGlobalState();
  try {
    const reply = await chrome.runtime.sendMessage({ type: "setGlobalEnabled", enabled: !globalEnabled });
    if (!reply?.ok || typeof reply.enabled !== "boolean") {
      throw Error(reply?.error || "Eklenti yanıt vermedi.");
    }
    globalEnabled = reply.enabled;
    await refresh();
    if (globalEnabled && pageSupported()) void waitForPage().catch(() => {});
  } catch (error) {
    showNote("globalError", `Manga Çeviri ayarı değiştirilemedi. ${error.message}`);
  } finally {
    globalBusy = false;
    renderGlobalState();
  }
}

/* Site ve görsel sunucusu izinleri */
async function activate() {
  if (tabId === void 0) return;
  const tab = await chrome.tabs.get(tabId);
  tabUrl = tab.url;
  if (!tabUrl || !pageSupported()) throw Error("Bu sayfada çeviri etkinleştirilemiyor.");
  const { origin, protocol, hostname } = new URL(tabUrl);
  if (!Contract.literalHost({ hostname })) throw Error("Bu sayfada çeviri etkinleştirilemiyor.");
  const granted = await chrome.permissions.request({ origins: [protocol + "//" + hostname + "/*"] });
  if (!granted) throw Error("İzin verilmedi. Bu sayfada çeviri başlatılmadı.");
  const origins = (await chrome.storage.local.get(READER_ORIGINS))[READER_ORIGINS] || [];
  if (!origins.includes(origin)) await chrome.storage.local.set({ [READER_ORIGINS]: [...origins, origin] });
  const r = await chrome.runtime.sendMessage({ type: "inject", tabId, origin });
  if (!r?.ok) throw Error(`Etkinleştirilemedi: ${r?.error ?? "bilinmeyen hata"}`);
  await waitForPage();
  if (!page) throw Error("Sayfa yanıt vermedi. Sayfayı yenileyip yeniden deneyin.");
}
async function onActivate() {
  const button = $("activate");
  button.disabled = true;
  try { await activate(); } catch (e) { setText("permNote", e.message); }
  finally { button.disabled = false; }
}
/** "Görsel alan adı için erişim izni gerekli: <köken>" hatalarından izin istenecek kökenler. */
const grantedOrigins = new Set();
// Sayfa, görsel adresine "https://*" yazabilir. Joker içeren köken izin deseninde bütün siteler demektir; yalnızca düz alan adı kabul edilir.
function literalOrigin(value) {
  try { const u = new URL(value); return u.origin === value && Contract.literalHost(u); } catch { return false; }
}
let lastErrors = [], grantDenied = false;
function missingOrigins(errors) {
  const out = new Set();
  for (const e of errors || []) {
    const m = /erişim izni gerekli: (https?:\/\/[^\s/]+)/.exec(e.message || "");
    if (m && !grantedOrigins.has(m[1]) && literalOrigin(m[1])) out.add(m[1]);
  }
  return [...out];
}
async function grantMissing() {
  const origins = missingOrigins(lastErrors);
  if (!origins.length) return;
  grantDenied = !await chrome.permissions.request({ origins: origins.map((o) => o + "/*") }).catch(() => false);
  if (grantDenied) { if (page) renderProgress(page); return; }
  for (const o of origins) grantedOrigins.add(o);
  // Yalnızca bu sunucuların görselleri yeniden denenir. Genel çeviri komutu, ilgisiz başarısız Claude sayfalarını da yeniden ücretlendirirdi.
  const r = await send({ type: "mt:retry-image-origins", origins });
  await refresh();
  showNote("actionNote", r.ok || r.unreachable ? "" : "İzin verildi ama görseller yeniden denenemedi. Geçerli sayfayı çevir düğmesini kullanın.");
}
async function grantImageOrigin() {
  try {
    const u = new URL($("imageOrigin").value);
    if (!["http:", "https:"].includes(u.protocol)) throw Error("HTTP veya HTTPS adresi girin.");
    if (!Contract.literalHost(u)) throw Error("Tek bir alan adı girin; * kullanılamaz.");
    const granted = await chrome.permissions.request({ origins: [u.origin + "/*"] });
    setText("imageOriginNote", granted ? "İzin verildi. Geçerli sayfayı çevir düğmesiyle yeniden deneyin." : "İzin verilmedi.");
  } catch (e) { setText("imageOriginNote", e instanceof TypeError ? "Geçerli bir adres girin (https:// ile başlamalı)." : e.message); }
}

/* Chrome yerleşik çeviri: dil paketi indirmesini Chrome yalnızca kullanıcı tıklamasıyla başlatır; bu yüzden düğme açılır penceredir. */
const chromeTranslator = globalThis.MangaFlowChrome ? new globalThis.MangaFlowChrome.ChromeBuiltinTranslator(globalThis) : null;
let chromeState = "checking", preparing = false;
const CHROME_NOTES = {
  unsupported: "Bu tarayıcıda yerleşik çeviri yok (masaüstü Chrome 138 veya üstü gerekir). OPUS-MT kullanılır.",
  unavailable: "Chrome bu cihazda İngilizce→Türkçe yerleşik çeviriyi sunmuyor. OPUS-MT kullanılır.",
  downloadable: "Türkçe dil paketi henüz indirilmedi. İndirilene kadar OPUS-MT kullanılır.",
  downloading: "Chrome Türkçe dil paketini indiriyor. Bitene kadar OPUS-MT kullanılır.",
  available: "Ücretsizdir ve bu bilgisayarda çalışır. Konuşma metni çeviri sunucusuna gönderilmez."
};
async function updateChromeStatus() {
  chromeState = chromeTranslator ? await chromeTranslator.availability() : "unsupported";
  if (!preparing) setText("chromeNote", CHROME_NOTES[chromeState] || CHROME_NOTES.unavailable);
  renderEngine();
}
async function prepareChrome() {
  if (!chromeTranslator || preparing) return;
  preparing = true;
  renderEngine();
  setText("chromeNote", "Chrome dil paketini hazırlıyor… İndirme sürerken bu pencereyi açık tutun.");
  let result;
  try {
    // Yüzde onar onar yazılır; canlı bölge ekran okuyucuyu her adımda konuşturmaz.
    const sample = await chromeTranslator.prepare((p) => setText("chromeNote", "Türkçe dil paketi indiriliyor: %" + 10 * Math.floor(10 * Math.min(1, p))));
    result = "Chrome çevirisi hazır. Deneme: “Hello, my friend!” → “" + sample + "”.";
  } catch (e) { result = "Chrome çevirisi hazırlanamadı: " + (e.message || e) + " OPUS-MT kullanılmaya devam eder."; }
  preparing = false;
  await updateChromeStatus().catch(() => {});
  setText("chromeNote", result);
}

/* Motor seçimi */
function chooseEngine(mode) {
  setText("gemmaNote", "");
  draftModel = null;
  // Klavyeyle listede gezinmek bile seçim olayı üretir: ücretli veya kurulum isteyen motor burada başlatılmaz.
  draftMode = mode === saved.translationMode || ["opus", "chrome"].includes(mode) ? null : mode;
  if (draftMode === null && mode !== saved.translationMode) void change({ translationMode: mode, ollamaEnabled: false });
  else renderEngine();
}
async function applyEngine() {
  if (engineBusy) return;
  engineBusy = true;
  renderEngine();
  $("translationMode").disabled = $("claudeModel").disabled = true;
  const mode = selectedMode();
  try {
    if (mode === "claude") await switchToClaude(); else await connectGemma(mode);
  } catch (e) {
    setText("gemmaNote", ENGINE_NAMES[mode] + " açılamadı: " + (e.message || e) + " Önceki çeviri motoru korunuyor.");
  } finally {
    engineBusy = false;
    $("translationMode").disabled = $("claudeModel").disabled = false;
    renderEngine();
    if ($("applyEngine").hidden && [document.body, $("applyEngine")].includes(document.activeElement)) $("translationMode").focus();
  }
}
async function switchToClaude() {
  const claudeModel = $("claudeModel").value;
  if (!await chrome.permissions.request({ origins: [CLAUDE_ORIGIN] })) throw Error("Claude API için erişim izni verilmedi.");
  if (!await claudeKeys.get()) { await renderClaudeKey(); throw Error("API anahtarı bulunamadı."); }
  if (!await change({ translationMode: "claude", ollamaEnabled: false, claudeModel })) throw Error("Motor ayarı kaydedilemedi.");
  draftMode = draftModel = null;
  setText("gemmaNote", "Claude " + MODEL_NAMES[claudeModel] + " kullanılıyor.");
}
// Motor ancak Ollama ve model hazırsa değişir.
async function connectGemma(mode) {
  let endpoint;
  try { endpoint = Contract.options({ ollamaEndpoint: $("ollamaEndpoint").value }).ollamaEndpoint; }
  catch (e) { throw e instanceof TypeError ? Error("Ollama adresi geçersiz (örnek: http://127.0.0.1:11434).") : e; }
  // İzin isteği kullanıcı tıklamasına bağlıdır; öncesinde await olmamalı.
  if (!await chrome.permissions.request({ origins: [endpoint + "/*"] })) throw Error("Yerel Ollama izni verilmedi.");
  setText("gemmaNote", "Ollama ve TranslateGemma kontrol ediliyor…");
  // Sınama ayar kaydetmeden yapılır; başarısız denemede okuyucu sekmeleri sıfırlanmaz.
  const r = await chrome.runtime.sendMessage({ type: "ollamaProbe", endpoint });
  if (!r?.ok) throw Error(r?.error || "Ollama yanıt vermedi.");
  if (!await change({ ollamaEnabled: true, ollamaEndpoint: endpoint, translationMode: mode })) throw Error("Motor ayarı kaydedilemedi.");
  draftMode = null;
  endpointEdited = false;
  setText("gemmaNote", mode === "hybrid" ? "Hibrit mod açık. İlk inceleme sırasında TranslateGemma yüklenir." : "TranslateGemma açık. İlk çeviride model belleğe yüklenir; bu biraz sürebilir.");
}
async function testOllama() {
  try {
    const r = await chrome.runtime.sendMessage({ type: "ollamaProbe" });
    setText("ollamaNote", r.ok ? "Ollama hazır: " + r.result.model + " / " + r.result.version.slice(0, 12) : r.error);
  } catch (e) { setText("ollamaNote", e.message); }
}

/* Claude */
async function renderClaudeUsage() {
  const total = (await chrome.storage.local.get(CLAUDE_USAGE_KEY))[CLAUDE_USAGE_KEY];
  claudeUsed = total?.requests > 0;
  setText("claudeUsage", usageSummary(total));
  renderEngine();
}
async function resetClaudeUsage() {
  const r = await chrome.runtime.sendMessage({ type: "claudeUsageReset" }).catch((e) => ({ ok: false, error: e.message }));
  if (!r?.ok) setText("claudeUsage", r?.error || "Sayaç sıfırlanamadı."); else await renderClaudeUsage();
}
// Anahtar chrome.storage.local'da değil, eklentiye özel depoda durur (claude-key-store.js).
async function renderClaudeKey() {
  const key = await claudeKeys.get();
  claudeKeySaved = !!key;
  $("claudeKey").value = "";
  $("claudeKey").placeholder = key ? "Kayıtlı: sk-ant-…" + key.slice(-4) : "sk-ant-...";
  // Kayıtlı anahtar varken alan kapalı durur; yazılmakta olan anahtar silinmediği için bu yalnızca kayıt ve silmeden sonra değişir.
  if ($("claudeKeyFold").open === claudeKeySaved) {
    const focused = $("claudeKeyFold").contains(document.activeElement);
    $("claudeKeyFold").open = !claudeKeySaved;
    if (focused) $("claudeKeyFold").querySelector("summary").focus();
  }
  renderEngine();
}
let probeRevision = 0, probing = false;
function cancelProbe() { if (probing) probeRevision++; }
async function saveClaude() {
  if (probing) return;
  const typed = $("claudeKey").value.trim(), model = $("claudeModel").value;
  const revision = ++probeRevision, note = (text) => setText("claudeNote", text), TESTING = "Claude bağlantısı sınanıyor…";
  const current = () => revision === probeRevision && $("claudeKey").value.trim() === typed &&
    $("claudeModel").value === model && $("translationMode").value === "claude";
  probing = true;
  $("saveClaude").disabled = true;
  try {
    if (typed && !/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(typed)) { note("Bu bir Claude API anahtarına benzemiyor (sk-ant- ile başlamalı)."); return; }
    if (!typed && !claudeKeySaved) { note("Önce API anahtarını yapıştırın."); return; }
    if (!await chrome.permissions.request({ origins: [CLAUDE_ORIGIN] })) { note("Claude API için erişim izni verilmedi."); return; }
    await settingsWrite;
    const before = await chrome.storage.local.get([KEY, ENABLED_KEY]), beforeKey = await claudeKeys.get();
    if (!current() || before[ENABLED_KEY] === false) return;
    if (!typed && !beforeKey) { note("Önce API anahtarını yapıştırın."); return; }
    note(TESTING);
    const r = await chrome.runtime.sendMessage({ type: "claudeProbe", key: typed || undefined, model });
    if (!current()) return;
    if (!r?.ok || !r.result?.sample) throw Error(r?.error || "Claude kullanılabilir bir çeviri döndürmedi.");
    const save = settingsWrite.then(async () => {
      const live = await chrome.storage.local.get([KEY, ENABLED_KEY]);
      if (!current() || live[ENABLED_KEY] === false || await claudeKeys.get() !== beforeKey ||
          JSON.stringify(live[KEY]) !== JSON.stringify(before[KEY])) return;
      const next = sanitizeSettings({ ...live[KEY], translationMode: "claude", ollamaEnabled: false, claudeModel: r.result.model });
      if (typed) await claudeKeys.set(typed);
      await chrome.storage.local.set({ [CLAUDE_KEY_VERIFIED]: Date.now(), [KEY]: next });
      return next;
    });
    settingsWrite = save.catch(() => {});
    const next = await save;
    if (!next) return;
    epoch++;
    saved = next;
    draftMode = draftModel = null;
    await renderClaudeKey();
    const sent = await send({ type: "settingsChanged", settings: next });
    showReply(sent);
    renderSettings();
    setText("gemmaNote", "");
    note("Claude hazır (" + r.result.model + "). Deneme sonucu “" + r.result.sample + "”. Yeni görseller Claude ile çevrilir.");
  } catch (e) { if (current()) note("Bağlantı doğrulanamadı, kayıtlı anahtar korunuyor. " + e.message); }
  finally {
    if ($("claudeNote").textContent === TESTING) note("Ayarlar değiştiği için sınama sonucu kullanılmadı.");
    probing = false;
    $("saveClaude").disabled = false;
  }
}
// Anahtar silinince yalnızca Claude modu OPUS'a döner; hibrit, Gemma veya Chrome seçimi korunur.
async function removeClaude() {
  cancelProbe();
  await claudeKeys.remove();
  await renderClaudeKey();
  const active = (await loadSettings()).translationMode === "claude";
  if (active) { draftMode = draftModel = null; await change({ translationMode: "opus" }); }
  setText("claudeNote", active ? "Anahtar silindi; OPUS-MT kullanılıyor." : "Anahtar silindi. Çeviri motorunuz değişmedi.");
  setText("gemmaNote", active ? "Anahtar silindi. OPUS-MT kullanılıyor." : "");
}

/** Geri alınamayan işler düğmenin yerinde, kapsamı yazılarak ikinci kez sorulur. */
function confirmInline(id, { text, yes, run }) {
  const button = $(id);
  button.addEventListener("click", () => {
    const box = document.createElement("div"), p = document.createElement("p"), row = document.createElement("div");
    const ok = document.createElement("button"), cancel = document.createElement("button");
    box.className = "confirm";
    box.setAttribute("role", "group");
    p.id = id + "Question";
    box.setAttribute("aria-labelledby", p.id);
    p.textContent = typeof text === "function" ? text() : text;
    row.className = "row";
    ok.type = cancel.type = "button";
    ok.className = "btn danger solid"; ok.textContent = yes;
    ok.setAttribute("aria-describedby", p.id);
    cancel.className = "btn"; cancel.textContent = "Vazgeç";
    row.append(cancel, ok);
    box.append(p, row);
    const close = () => {
      const focused = box.contains(document.activeElement) || document.activeElement === document.body;
      box.remove();
      button.hidden = id === "removeClaude" && !claudeKeySaved;
      if (focused) (button.disabled || !button.offsetParent ? button.closest(".section").querySelector("summary") : button).focus();
    };
    cancel.addEventListener("click", close);
    box.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } });
    ok.addEventListener("click", async () => {
      ok.disabled = cancel.disabled = true;
      try { await run(); } finally { close(); }
    });
    button.hidden = true;
    button.after(box);
    cancel.focus();
  });
}
async function clearCache() {
  setText("correctionNote", "Önbellek temizleniyor…");
  const r = await send({ type: "clearCache" });
  epoch++;
  if (r.ok) render(r.status);
  setText("correctionNote", r.ok ? "Önbellek temizlendi." : "Önbellek temizlenemedi. " + r.error);
}
async function clearCorrections() {
  const r = await send({ type: "clearCorrections" });
  setText("correctionNote", r.ok ? "Elle düzeltilen çeviriler silindi." : r.error || "Düzeltmeler silinemedi.");
}

/* Bölümler: aynı anda biri açık kalır ve son açılan hatırlanır. */
function setupSections() {
  const sections = [...document.querySelectorAll(".section")];
  let remembered = "";
  try { remembered = localStorage.getItem(SECTION_KEY) || ""; } catch {}
  for (const section of sections) {
    if (section.id === remembered) section.open = true;
    section.querySelector("summary").addEventListener("click", () => {
      const opening = !section.open;
      if (opening) for (const other of sections) if (other !== section) other.open = false;
      try { localStorage.setItem(SECTION_KEY, opening ? section.id : ""); } catch {}
      if (!opening) return;
      const reveal = () => {
        const { top, bottom, height } = section.getBoundingClientRect();
        if (top < 0 || bottom > innerHeight) section.scrollIntoView({ block: height > innerHeight ? "start" : "nearest" });
      };
      requestAnimationFrame(reveal);
      // Chrome pencereyi içerik büyüdükten sonra uzatır; konum yeni yüksekliğe göre bir kez daha ayarlanır.
      window.addEventListener("resize", reveal);
      setTimeout(() => window.removeEventListener("resize", reveal), 400);
    });
  }
}

function bindControls() {
  const on = (id, type, handler) => $(id).addEventListener(type, handler);
  const toggles = ["auto:autoTranslate", "showOriginal", "matchTextStyle", "matchTextColor", "quickPreview", "allowOpusFallback", "chapterMemory"];
  for (const entry of toggles) {
    const [id, name = id] = entry.split(":");
    on(id, "change", (e) => void change({ [name]: e.target.checked }));
  }
  on("globalToggle", "click", () => void toggleGlobal());
  on("globalOn", "click", () => void toggleGlobal());
  on("activate", "click", () => void onActivate());
  on("grantNeededBtn", "click", () => void grantMissing());
  on("translateNow", "click", async () => { const r = await send({ type: "translateNow" }); epoch++; showReply(r); });
  on("deactivate", "click", async () => { await send({ type: "deactivate" }); epoch++; await refresh(); });
  on("fontScale", "input", (e) => showFontScale(e.target.value));
  on("fontScale", "change", (e) => void change({ fontScale: Number(e.target.value) }));
  on("profile", "change", (e) => void change({ profile: e.target.value }));
  on("readingDirection", "change", (e) => void change({ readingDirection: e.target.value }));
  on("overlayFontChoice", "change", (e) => {
    const overlayFont = e.target.value;
    choosingLocalFont = overlayFont === "custom";
    show("overlayFontCustom", choosingLocalFont);
    if (choosingLocalFont) { $("overlayFont").focus(); return; }
    $("overlayFont").value = "";
    void change({ overlayFont });
  });
  on("overlayFont", "change", (e) => {
    const overlayFont = normalizeOverlayFont(e.target.value);
    e.target.value = overlayFont;
    choosingLocalFont = false;
    void change({ overlayFont });
  });
  // Ad yazmadan çıkılırsa menü, kullanılmayan "cihaz fontu" seçiminde takılı kalmaz.
  on("overlayFont", "blur", (e) => {
    if (!choosingLocalFont || e.target.value.trim()) return;
    choosingLocalFont = false;
    renderOverlayFont(saved.overlayFont);
  });
  on("overlayFont", "keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      e.target.blur();
    }
  });
  for (const id of ["translationMode", "claudeModel"]) on(id, "change", cancelProbe);
  on("claudeKey", "input", cancelProbe);
  on("translationMode", "change", (e) => chooseEngine(e.target.value));
  on("claudeModel", "change", (e) => { draftModel = e.target.value; renderEngine(); });
  on("applyEngine", "click", () => void applyEngine());
  on("ollamaEndpoint", "input", (e) => { endpointEdited = e.target.value.trim() !== saved.ollamaEndpoint; setText("ollamaNote", ""); renderEngine(); });
  on("testOllama", "click", () => void testOllama());
  on("prepareChrome", "click", () => void prepareChrome());
  on("saveClaude", "click", () => void saveClaude());
  on("memoryDepth", "change", (e) => void change({ memoryDepth: Number(e.target.value) }));
  on("memoryView", "toggle", () => void showPairs());
  on("clearChapter", "click", () => void clearChapter());
  on("glossary", "input", () => { glossaryEdited = true; setText("glossaryNote", ""); });
  on("saveTranslationContext", "click", () => void saveGlossary());
  on("seriesGlossary", "input", () => { seriesEdited = true; setText("seriesNote", ""); });
  on("saveSeries", "click", () => void saveSeries());
  on("grantImageOrigin", "click", () => void grantImageOrigin());
  confirmInline("removeClaude", { text: "Kayıtlı API anahtarı bu tarayıcıdan silinir. Claude açıksa OPUS-MT’ye dönülür.", yes: "Anahtarı sil", run: removeClaude });
  confirmInline("resetClaudeUsage", { text: "Bu cihazdaki istek, token ve tutar toplamı sıfırlanır. Anthropic faturanız değişmez.", yes: "Sayacı sıfırla", run: resetClaudeUsage });
  confirmInline("clearCache", {
    text: () => "Tüm sitelerin kayıtlı OCR ve çeviri sonuçları silinir. Sayfalar yeniden çevrilir" + (saved.translationMode === "claude" ? "; Claude ile yeniden çevirmek ücretlidir." : "."),
    yes: "Önbelleği temizle", run: clearCache });
  confirmInline("clearCorrections", { text: "Bu sitede balonlara elle yazdığınız bütün düzeltmeler silinir. Geri alınamaz.", yes: "Düzeltmeleri sil", run: clearCorrections });
}
async function init() {
  setupSections();
  bindControls();
  setText("extensionOrigin", "chrome-extension://" + chrome.runtime.id);
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab?.id;
  tabUrl = tab?.url;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[LEGACY_CLAUDE_KEY] || changes[CLAUDE_KEY_VERIFIED] || changes[KEY] || changes[ENABLED_KEY]) cancelProbe();
    if (changes[CLAUDE_USAGE_KEY]) void renderClaudeUsage();
    if (!changes[ENABLED_KEY]) return;
    globalEnabled = changes[ENABLED_KEY].newValue !== false;
    renderGlobalState();
    void refresh();
  });
  try {
    saved = await loadSettings();
    globalEnabled = (await chrome.storage.local.get(ENABLED_KEY))[ENABLED_KEY] !== false;
  } catch {
    setText("globalState", "Genel ayar okunamadı");
    setText("panelTitle", "Ayarlar okunamadı");
    showNote("globalError", "Manga Çeviri penceresini yeniden açıp deneyin.");
    return;
  }
  renderGlobalState();
  void renderClaudeKey().catch(() => setText("claudeNote", "Kayıtlı anahtar okunamadı. Pencereyi yeniden açıp deneyin."));
  void renderClaudeUsage().catch(() => {});
  void updateChromeStatus().catch(() => {});
  await poll();
}
void init().catch((e) => showNote("globalError", e.message));
