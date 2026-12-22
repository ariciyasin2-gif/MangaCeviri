// PP-OCR (PaddleOCR) motoru: DBNet metin algılama (PP-OCRv6 tiny det) + CTC tanıma (en_PP-OCRv5 mobile rec), onnxruntime-web WASM.
// Sonuç biçimi: {width,height,lines:[{text,confidence(0-100),box:{x,y,w,h}}],ms}
// Çekirdek DOM'dan bağımsızdır (Node testleri aynı kodu çalıştırır); tarayıcı bağlantısı en alttadır.
// blankRange/bandPad/bandGap: boş (tek renkli) satır bantları algılamaya gönderilmez (webtoon kare araları).
export const PADDLE_DEFAULTS = { detMaxWidth: 640, tile: 1536, overlap: 160, thresh: 0.3, boxThresh: 0.5, unclip: 1.5, minSize: 3, recH: 48, recMaxW: 1600, batch: 8, batchSlack: 1.15, blankRange: 40, bandPad: 32, bandGap: 96 };
/** Cihaza göre güvenli RGBA/ara tensör bütçesi; deviceMemory GB cinsindendir. */
export function maxPixelsForDevice(deviceMemory = globalThis.navigator?.deviceMemory) {
  if (!Number.isFinite(deviceMemory) || deviceMemory <= 2) return 16_000_000;
  if (deviceMemory <= 4) return 32_000_000;
  if (deviceMemory <= 8) return 64_000_000;
  return 96_000_000;
}
export const PADDLE_MODELS = { det: 'models/PaddlePaddle/PP-OCRv6_tiny_det_onnx/inference.onnx', rec: 'models/PaddlePaddle/en_PP-OCRv5_mobile_rec_onnx/inference.onnx', recConfig: 'models/PaddlePaddle/en_PP-OCRv5_mobile_rec_onnx/inference.yml' };
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
// Piksel değeri (0-255) → tensör değeri tabloları: piksel başına bölme yapılmaz, sonuç bire bir aynıdır.
const DET_LUT = MEAN.map((mean, c) => Float32Array.from({ length: 256 }, (_, v) => (v / 255 - mean) / STD[c]));
const REC_LUT = Float32Array.from({ length: 256 }, (_, v) => v / 127.5 - 1);
const abortError = () => new DOMException('İptal edildi', 'AbortError');

/** inference.yml içindeki PostProcess.character_dict listesini okur (yalnızca düz ve tek tırnaklı YAML değerleri). */
export function parseCharacterDict(yml) {
  const lines = yml.split(/\r?\n/), start = lines.findIndex(l => /^\s*character_dict:\s*$/.test(l));
  if (start < 0) throw Error('PP-OCR sözlüğü bulunamadı');
  const dict = [];
  for (let i = start + 1; i < lines.length; i++) {
    const m = lines[i].match(/^\s*- (.*)$/); if (!m) break;
    let v = m[1];
    if (v.startsWith("'")) { if (!v.endsWith("'") || v.length < 2) throw Error('PP-OCR sözlüğü okunamadı'); v = v.slice(1, -1).replace(/''/g, "'"); }
    else if (v.startsWith('"')) throw Error('PP-OCR sözlüğünde desteklenmeyen değer');
    dict.push(v);
  }
  if (dict.length < 10) throw Error('PP-OCR sözlüğü eksik');
  return dict;
}
/** Tek tuval yeniden kullanılır (her kırpma için yeni tuval oluşturmak yavaştı); okunmayan bölge temizlenir. */
function painter(makeCanvas) {
  let c, x;
  return (img, sx, sy, sw, sh, dw, dh) => {
    if (!c || c.width < dw || c.height < dh) { c = makeCanvas(Math.max(dw, c?.width || 0), Math.max(dh, c?.height || 0)); x = c.getContext('2d', { willReadFrequently: true }); }
    x.clearRect(0, 0, dw, dh); x.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);
    const data = x.getImageData(0, 0, dw, dh).data;
    // Algılama ve tanıma aynı beyaz zemine birleştirilmiş pikselleri kullanır.
    for (let i = 0, n = data.length; i < n; i += 4) {
      const alpha = data[i+3];
      if (alpha === 255) continue;
      for (let c=0; c<3; c++) data[i+c] = 255 - (255-data[i+c])*alpha/255;
      data[i+3] = 255;
    }
    return data;
  };
}
/** Metin içerebilecek satır bantları: parlaklık aralığı blankRange'i aşan satırlar, bandPad kadar genişletilip bandGap'ten yakınsa birleştirilir. */
export function activeBands(rgba, w, h, o = PADDLE_DEFAULTS) {
  const bands = [];
  for (let y = 0; y < h; y++) {
    let lo = 255, hi = 0;
    for (let i = y * w * 4, e = i + w * 4; i < e; i += 4) { const gray = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8; const v = rgba[i+3] === 255 ? gray : 255 - (255-gray)*rgba[i+3]/255; if (v < lo) lo = v; if (v > hi) hi = v; if (hi - lo > o.blankRange) break; }
    if (hi - lo <= o.blankRange) continue;
    const y0 = Math.max(0, y - o.bandPad), y1 = Math.min(h, y + 1 + o.bandPad), last = bands.at(-1);
    if (last && y0 - last[1] <= o.bandGap) last[1] = y1; else bands.push([y0, y1]);
  }
  return bands;
}
/** RGBA → CHW, BGR sırası, ImageNet normalizasyonu (Paddle algılama eğitimiyle aynı); [y0, y0+vh) satırları, doldurma 0 (ortalama). */
function detTensor(rgba, w, h, y0, vh) {
  const t = new Float32Array(3 * w * h), n = w * h, [B, G, R] = DET_LUT;
  for (let i = 0, p = y0 * w * 4, end = w * vh; i < end; i++, p += 4) { t[i] = B[rgba[p + 2]]; t[n + i] = G[rgba[p + 1]]; t[2 * n + i] = R[rgba[p]]; }
  return t;
}
/** Dikey bir satırı 90° döndürerek güvenli bir yatay OCR kırpıntısı üretir. */
function rotatedCrop(img, box, makeCanvas, degrees) {
  const angle = degrees * Math.PI / 180, cW = Math.max(1, Math.ceil(Math.abs(box.w * Math.cos(angle)) + Math.abs(box.h * Math.sin(angle)))), cH = Math.max(1, Math.ceil(Math.abs(box.w * Math.sin(angle)) + Math.abs(box.h * Math.cos(angle))));
  const c = makeCanvas(cW, cH), ctx = c.getContext('2d');
  if (!ctx?.translate || !ctx?.rotate) return null;
  ctx.clearRect(0, 0, c.width, c.height);
  ctx.translate(c.width / 2, c.height / 2); ctx.rotate(angle);
  ctx.drawImage(img, box.x, box.y, box.w, box.h, -box.w / 2, -box.h / 2, box.w, box.h);
  return {data: ctx.getImageData(0, 0, c.width, c.height).data, width: c.width, height: c.height};
}
/** DB son işleme: eşik → 8-komşu bağlı bileşenler → eksen hizalı kutu → ortalama olasılık → unclip genişletmesi. */
export function dbBoxes(prob, w, h, o = PADDLE_DEFAULTS) {
  // Maskenin çevresinde bir piksellik boş kenar vardır: komşu ararken sınır denetimi gerekmez.
  const W = w + 2, mask = new Uint8Array(W * (h + 2)), { thresh } = o;
  let count = 0;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0, m = (y + 1) * W + 1; x < w; x++, i++, m++) if (prob[i] > thresh) { mask[m] = 1; count++; }
  const stack = new Int32Array(count), boxes = [];
  for (let s = W + 1; count && s < mask.length; s++) {
    if (mask[s] !== 1) continue;
    let top = 0, x0 = w, y0 = h, x1 = -1, y1 = -1; stack[top++] = s; mask[s] = 0;
    while (top) {
      const i = stack[--top], col = i % W, x = col - 1, y = (i - col) / W - 1; count--;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let row = i - W; row <= i + W; row += W) for (let j = row - 1; j <= row + 1; j++) if (mask[j] === 1) { mask[j] = 0; stack[top++] = j; }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    if (Math.min(bw, bh) < o.minSize) continue;
    let sum = 0; for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) sum += prob[y * w + x];
    const score = sum / (bw * bh);
    if (score < o.boxThresh) continue;
    const d = bw * bh * o.unclip / (2 * (bw + bh));
    boxes.push({ x: x0 - d, y: y0 - d, w: bw + 2 * d, h: bh + 2 * d, score, d });
  }
  return boxes;
}
const ALNUM = /[\p{L}\p{N}]/u;
/**
 * CTC açgözlü çözüm: tekrarları birleştir, boş sınıfı (0) at; sözlükten sonraki son sınıf boşluk karakteridir.
 * Güven (0-100): harf/rakamların ortalama olasılığı ile en belirsiz harfin karışımı (0.6·ort + 0.4·min).
 * Noktalama ("?", "...") belirsizliği cezalandırılmaz; çizimdeki Korece SFX'ten çıkan "mtat" gibi çöpte en az
 * bir harf çok belirsizdir ve güven content.js'in tek satır eşiğinin (70) altına düşer.
 */
export function ctcDecode(data, T, C, dict) {
  let text = '', sum = 0, n = 0, lsum = 0, ln = 0, lmin = 1, prev = -1;
  for (let t = 0; t < T; t++) {
    let best = 0, bp = -Infinity; const o = t * C;
    for (let c = 0; c < C; c++) if (data[o + c] > bp) { bp = data[o + c]; best = c; }
    if (best !== 0 && best !== prev) {
      const ch = best - 1 < dict.length ? dict[best - 1] : ' '; text += ch; sum += bp; n++;
      if (ALNUM.test(ch)) { lsum += bp; ln++; if (bp < lmin) lmin = bp; }
    }
    prev = best;
  }
  const confidence = ln ? 100 * (0.6 * lsum / ln + 0.4 * lmin) : n ? 100 * sum / n : 0;
  return { text: text.replace(/\s+/g, ' ').trim(), confidence };
}
/**
 * Sıkı satır aralığında unclip genişletmesi kutuyu alttaki/üstteki satırın harflerine taşırır ("my life." satırının "l/f" uçları
 * "I will protect..." kırpmasına girip tanımayı bozuyordu). Yatayda örtüşen iki kutu dikeyde de örtüşüyorsa sınır, iki çekirdek
 * (genişletilmemiş) bölgenin ortasına çekilir. Kutular yerinde değişir; d = her yöndeki genişletme payı.
 */
export function separateLines(boxes) {
  for (const a of boxes) for (const b of boxes) {
    if (a === b || a.y + a.h / 2 >= b.y + b.h / 2) continue; // a üstte
    const ho = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), aCore = a.y + a.h - a.d, bCore = b.y + b.d;
    if (ho <= 0 || a.y + a.h <= b.y || bCore <= aCore) continue;
    const m = (aCore + bCore) / 2;
    if (a.y + a.h > m) a.h = m - a.y;
    if (b.y < m) { b.h -= m - b.y; b.y = m; }
  }
  return boxes;
}
/** Aynı satırda kelime aralığıyla bölünmüş kutuları tek satıra birleştirir (content.js gruplaması satır bekler). */
export function mergeLines(lines) {
  const ls = [...lines].sort((a, b) => a.box.x - b.box.x);
  for (let changed = true; changed;) {
    changed = false;
    outer: for (let i = 0; i < ls.length; i++) for (let j = 0; j < ls.length; j++) {
      if (i === j) continue; const a = ls[i].box, b = ls[j].box;
      if (b.x < a.x) continue;
      const mh = Math.min(a.h, b.h), vo = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y), gap = b.x - (a.x + a.w);
      if (vo < 0.6 * mh || Math.max(a.h, b.h) > 1.6 * mh || gap > mh || gap < -0.5 * mh) continue;
      const la = ls[i].text.length, lb = ls[j].text.length, x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
      ls[i] = { text: ls[i].text + ' ' + ls[j].text, confidence: (ls[i].confidence * la + ls[j].confidence * lb) / Math.max(1, la + lb), box: { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y } };
      ls.splice(j, 1); changed = true; break outer;
    }
  }
  return ls.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
}
/**
 * Kutuları tanıma genişliğine göre sıralayıp gruplar. Gruptaki her satır en genişine kadar doldurulur ve dolgu da hesaplanır;
 * bu yüzden yalnızca genişliği ilk satırın batchSlack katını aşmayanlar aynı gruba girer (sabit 8'li gruplar tanımayı ~%50 yavaşlatıyordu).
 */
export function planRecognition(boxes, o = PADDLE_DEFAULTS) {
  const items = boxes.map(box => ({ box, rw: Math.max(8, Math.min(o.recMaxW, Math.ceil(o.recH * box.w / box.h))) })).sort((a, b) => a.rw - b.rw), groups = [];
  for (const it of items) { const g = groups.at(-1); if (g && g.length < o.batch && it.rw <= g[0].rw * o.batchSlack) g.push(it); else groups.push([it]); }
  return groups;
}
/** Event loop'a bir tur verir: iptal mesajı ancak böyle işlenebilir (WASM çalışması ve mikro görevler araya girmez).
 *  setTimeout art arda çağrılınca her turda ~5 ms bekletir; postTask beklemeden sıraya girer. */
const yieldTask = () => globalThis.scheduler?.postTask ? globalThis.scheduler.postTask(() => {}) : new Promise(r => setTimeout(r, 0));
/**
 * Tüm görsel: algılama (en fazla detMaxWidth genişlik, örtüşen dikey dilimler, boş bantlar atlanır) → kırp → toplu tanıma → satır birleştirme.
 * signal verilirse her algılama/tanıma adımı arasında event loop'a dönülür ve iptal denetlenir.
 */
export async function recognizeImage(img, width, height, deps, opts = {}, signal) {
  const o = { ...PADDLE_DEFAULTS, ...opts }, { ort, det, rec, dict, makeCanvas } = deps;
  const step = async () => { if (!signal) return; await yieldTask(); if (signal.aborted) throw abortError(); };
  const t0 = performance.now(), paint = painter(makeCanvas), stats = { detRuns: 0, detRows: 0, recRuns: 0, boxes: 0, detMs: 0, recMs: 0 };
  const dw = Math.max(32, Math.round(Math.min(width, o.detMaxWidth) / 32) * 32), s = dw / width, dh = Math.round(height * s), raw = [];
  for (let ty = 0; ty < dh; ty += o.tile - o.overlap) {
    const vh = Math.min(o.tile, dh - ty), rgba = paint(img, 0, ty / s, width, vh / s, dw, vh);
    const ownTop = ty === 0 ? 0 : o.overlap / 2, ownBottom = ty + vh >= dh ? Infinity : vh - o.overlap / 2;
    for (const [y0, y1] of activeBands(rgba, dw, vh, o)) {
      const bh = y1 - y0, th = Math.ceil(bh / 32) * 32;
      const out = await det.run({ [det.inputNames[0]]: new ort.Tensor('float32', detTensor(rgba, dw, th, y0, bh), [1, 3, th, dw]) });
      stats.detRuns++; stats.detRows += th;
      for (const b of dbBoxes(out[det.outputNames[0]].data, dw, th, o)) { const cy = y0 + b.y + b.h / 2; if (cy >= ownTop && cy < ownBottom) raw.push({ x: b.x / s, y: (b.y + y0 + ty) / s, w: b.w / s, h: b.h / s, d: b.d / s }); }
      await step();
    }
    if (ty + vh >= dh) break;
  }
  stats.detMs = performance.now() - t0;
  separateLines(raw);
  const boxes = raw.map(b => { const x = Math.max(0, Math.floor(b.x)), y = Math.max(0, Math.floor(b.y)); return { x, y, w: Math.min(width, Math.ceil(b.x + b.w)) - x, h: Math.min(height, Math.ceil(b.y + b.h)) - y }; }).filter(b => b.w > 2 && b.h > 2);
  stats.boxes = boxes.length;
  const lines = [], H = o.recH;
  for (const group of planRecognition(boxes, o)) {
    const W = group.at(-1).rw, n = W * H, t = new Float32Array(group.length * 3 * n);
    group.forEach((g, k) => {
      const rgba = paint(img, g.box.x, g.box.y, g.box.w, g.box.h, g.rw, H), base = k * 3 * n;
      for (let y = 0; y < H; y++) for (let x = 0; x < g.rw; x++) { const p = (y * g.rw + x) * 4, q = y * W + x;
        t[base + q] = REC_LUT[rgba[p + 2]]; t[base + n + q] = REC_LUT[rgba[p + 1]]; t[base + 2 * n + q] = REC_LUT[rgba[p]]; }
    });
    const out = await rec.run({ [rec.inputNames[0]]: new ort.Tensor('float32', t, [group.length, 3, H, W]) }); stats.recRuns++;
    const r = out[rec.outputNames[0]], [, T, C] = r.dims;
    for (let k = 0; k < group.length; k++) {
      const g = group[k]; let d = ctcDecode(r.data.subarray(k * T * C, (k + 1) * T * C), T, C, dict);
      // Dikey kutular ve belirsiz kısa replikler için tek kontrollü yön denemesi; yatay satırlara ek maliyet getirmez.
      const retryAngles = d.confidence < 78 && g.box.h > g.box.w * 1.25 ? [90, -90]
        : d.confidence < 68 && g.box.w > g.box.h * 1.5 ? [12, -12] : [];
      if (retryAngles.length) {
        await step(); // Bir gruptaki 8 satırın 16 denemesi iptali saniyelerce bekletmesin.
        try {
          for (const angle of retryAngles) {
            const crop = rotatedCrop(img, g.box, makeCanvas, angle);
            if (!crop) break;
            const rw = Math.max(8, Math.min(o.recMaxW, Math.ceil(H * crop.width / crop.height))), n2 = rw * H, input = new Float32Array(3 * n2);
            for (let y = 0; y < H; y++) for (let x = 0; x < rw; x++) {
              const sx = Math.min(crop.width - 1, Math.floor(x * crop.width / rw)), sy = Math.min(crop.height - 1, Math.floor(y * crop.height / H));
              const p = (sy * crop.width + sx) * 4, q = y * rw + x;
              input[q] = crop.data[p + 2] / 127.5 - 1; input[n2 + q] = crop.data[p + 1] / 127.5 - 1; input[2 * n2 + q] = crop.data[p] / 127.5 - 1;
            }
            const retry = await rec.run({[rec.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, H, rw])}); stats.recRuns++;
            const rr = retry[rec.outputNames[0]], [, rT, rC] = rr.dims, candidate = ctcDecode(rr.data, rT, rC, dict);
            if (candidate.confidence > d.confidence) d = candidate;
          }
        } catch { /* canvases that cannot rotate keep the original OCR result */ }
      }
      if (d.text) lines.push({ ...d, box: g.box });
    }
    await step();
  }
  stats.recMs = performance.now() - t0 - stats.detMs;
  return { width, height, lines: mergeLines(lines), ms: performance.now() - t0, stats };
}

// --- Tarayıcı (offscreen belge) bağlantısı ---
let enginePromise, warmupPromise, lastRun = Promise.resolve(), idleReleaseTimer;
/** Bekleme süresince OCR çalışmazsa motor oturumlarını serbest bırakır. Offscreen tarafı bu API'yi çağırabilir. */
export function schedulePaddleIdleRelease(delayMs = 60_000) {
  clearTimeout(idleReleaseTimer);
  idleReleaseTimer = setTimeout(() => {
    idleReleaseTimer = undefined;
    void lastRun.then(() => cancelPaddle());
  }, Math.max(0, delayMs));
}
function keepPaddleWarm() { clearTimeout(idleReleaseTimer); idleReleaseTimer = undefined; }
/** İptal edilince hemen reddeder; alttaki iş bir sonraki adım sınırında kendisi durur. */
export function interrupted(p, signal) { return new Promise((resolve, reject) => { const abort = () => reject(abortError()); if (signal.aborted) return abort(); signal.addEventListener('abort', abort, { once: true }); Promise.resolve(p).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort)); }); }
function loadEngine(onState) {
  return enginePromise ??= (async () => {
    onState('OCR: PP-OCR modelleri yükleniyor');
    const url = p => chrome.runtime.getURL(p);
    const ort = await import(url('vendor/ort.webgpu.min.mjs'));
    // Çok iş parçacıklı WASM, manifest'teki COOP/COEP (cross-origin isolation) sayesinde kullanılır; yoksa 1'e düşer.
    ort.env.wasm.wasmPaths = url('vendor/'); ort.env.wasm.numThreads = globalThis.MangaFlowTranslation?.wasmThreads() || 1; ort.env.wasm.proxy = false; ort.env.logLevel = 'error';
    const so = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
    const [det, rec, yml] = await Promise.all([ort.InferenceSession.create(url(PADDLE_MODELS.det), so), ort.InferenceSession.create(url(PADDLE_MODELS.rec), so), fetch(url(PADDLE_MODELS.recConfig)).then(r => r.text())]);
    onState('OCR: PP-OCR hazır');
    return { ort, det, rec, dict: parseCharacterDict(yml), makeCanvas: (w, h) => new OffscreenCanvas(w, h) };
  })().catch(e => { enginePromise = undefined; throw e; });
}
/** Modelleri yükler ve küçük bir boş çalıştırmayla WASM çekirdeklerini/belleği hazırlar (ilk gerçek görsel daha hızlı başlar). */
export async function warmupPaddle(onState) {
  if (warmupPromise) return warmupPromise;
  keepPaddleWarm();
  const run = lastRun.then(async () => {
    const { ort, det, rec } = await loadEngine(onState);
    await det.run({ [det.inputNames[0]]: new ort.Tensor('float32', new Float32Array(3 * 64 * 64), [1, 3, 64, 64]) });
    await rec.run({ [rec.inputNames[0]]: new ort.Tensor('float32', new Float32Array(3 * 48 * 96), [1, 3, 48, 96]) });
  });
  lastRun = run.catch(() => {});
  warmupPromise = run;
  try {
    await run;
    schedulePaddleIdleRelease();
  } catch (error) {
    if (warmupPromise === run) warmupPromise = undefined;
    throw error;
  }
}
/** Zaman aşımı: oturumlar bir sonraki istekte yeniden oluşturulur; eskiler, süren çalıştırma bitince serbest bırakılır. */
export function cancelPaddle() {
  clearTimeout(idleReleaseTimer); idleReleaseTimer = undefined;
  warmupPromise = undefined;
  const old = enginePromise, running = lastRun; enginePromise = undefined;
  old?.then(d => running.finally(() => { d.det.release?.(); d.rec.release?.(); })).catch(() => {});
}
const PREVIOUS_RUN_WAIT = 10000;
export async function recognizePaddle(data, signal, onState) {
  keepPaddleWarm();
  const start = performance.now(), previous = lastRun;
  const work = (async () => {
    // Aynı oturumda iki çalıştırma üst üste binmez; önceki iş takılı kaldıysa motor yenilenir.
    let timer;
    const settled = await Promise.race([
      previous.then(() => true),
      new Promise(resolve => { timer = setTimeout(() => resolve(false), PREVIOUS_RUN_WAIT); })
    ]);
    clearTimeout(timer);
    if (!settled) cancelPaddle();
    if (signal.aborted) throw abortError();
    const deps = await loadEngine(onState);
    if (signal.aborted) throw abortError();
    const img = await createImageBitmap(await (await fetch(data)).blob());
    try {
      if (img.width > 8192 || img.width * img.height > maxPixelsForDevice()) throw Error('Görsel güvenli bellek sınırını aşıyor');
      if (signal.aborted) throw abortError();
      onState('OCR: PP-OCR metin okuyor');
      return await recognizeImage(img, img.width, img.height, deps, {}, signal);
    } finally { img.close(); }
  })();
  lastRun = work.then(() => {}, () => {});
  void lastRun.then(() => schedulePaddleIdleRelease());
  const r = await interrupted(work, signal);
  return { ...r, ms: performance.now() - start };
}
