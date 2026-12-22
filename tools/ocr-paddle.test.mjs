import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCharacterDict, ctcDecode, dbBoxes, mergeLines, activeBands, planRecognition, separateLines, recognizeImage, PADDLE_DEFAULTS, maxPixelsForDevice } from '../ocr-paddle.js';

test('cihaz belleği için OCR piksel sınırı belirlenir; bilinmeyen bellek temkinli kalır', () => {
  assert.equal(maxPixelsForDevice(2), 16_000_000);
  assert.equal(maxPixelsForDevice(4), 32_000_000);
  assert.equal(maxPixelsForDevice(8), 64_000_000);
  assert.equal(maxPixelsForDevice(16), 96_000_000);
  assert.equal(maxPixelsForDevice(undefined), 16_000_000);
});

test('PP-OCR sözlüğü inference.yml içinden okunur (tek tırnak kaçışı dahil)', () => {
  const yml = "PostProcess:\n  name: CTCLabelDecode\n  character_dict:\n" + ['a', 'b', "''''", "'!'", ':', 'c', 'd', 'e', 'f', 'g', 'h'].map(v => '  - ' + v).join('\n') + '\nPreProcess:\n';
  assert.deepEqual(parseCharacterDict(yml), ['a', 'b', "'", '!', ':', 'c', 'd', 'e', 'f', 'g', 'h']);
  assert.throws(() => parseCharacterDict('x: 1'));
});

test('CTC açgözlü çözüm tekrarları birleştirir, boşluğu atar, son sınıfı boşluk sayar', () => {
  const dict = ['H', 'I'], C = 4, steps = [1, 1, 0, 2, 3, 2, 2, 0];
  const data = new Float32Array(steps.length * C); steps.forEach((c, t) => { data[t * C + c] = 0.9; });
  const r = ctcDecode(data, steps.length, C, dict);
  assert.equal(r.text, 'HI I'); assert.ok(Math.abs(r.confidence - 90) < 1e-3);
});

test('DB son işleme ayrı metin bölgelerini kutulara çevirir ve zayıfları eler', () => {
  const w = 40, h = 20, prob = new Float32Array(w * h);
  for (let y = 4; y < 8; y++) for (let x = 2; x < 20; x++) prob[y * w + x] = 0.9;
  for (let y = 12; y < 16; y++) for (let x = 2; x < 20; x++) prob[y * w + x] = 0.35; // düşük ortalama: elenir
  const boxes = dbBoxes(prob, w, h);
  assert.equal(boxes.length, 1); assert.ok(boxes[0].x < 2 && boxes[0].w > 18 && boxes[0].y < 4);
});

test('Aynı satırdaki kelime kutuları birleşir, alt satır ayrı kalır', () => {
  const l = (text, x, y, w) => ({ text, confidence: 90, box: { x, y, w, h: 30 } });
  const r = mergeLines([l('YES,', 120, 0, 60), l('OH,', 40, 2, 50), l('SIR!', 50, 40, 60)]);
  assert.deepEqual(r.map(x => x.text), ['OH, YES,', 'SIR!']);
});

/** Her adımda en olası sınıf ve olasılığı verilen CTC çıktısı. */
function ctc(steps, C) { const d = new Float32Array(steps.length * C); steps.forEach(([c, p], t) => { d[t * C + c] = p; }); return d; }
test('PP-OCR güveni: noktalama belirsizliği cezalandırılmaz, tek çok belirsiz harf (SFX çöpü) eşiğin altına iner', () => {
  const dict = ['W', 'H', 'A', 'T', '?', 'm', 't', 'a'], C = dict.length + 2, id = ch => dict.indexOf(ch) + 1;
  const what = ctcDecode(ctc([[id('W'), 1], [id('H'), 1], [id('A'), 1], [id('T'), 1], [id('?'), 0.5]], C), 5, C, dict);
  assert.equal(what.text, 'WHAT?'); assert.ok(what.confidence > 99, 'kısa gerçek balon 70 eşiğinin üstünde kalmalı');
  const junk = ctcDecode(ctc([[id('m'), 0.49], [id('t'), 0.68], [id('a'), 0.37], [id('t'), 0.85]], C), 4, C, dict);
  assert.equal(junk.text, 'mtat'); assert.ok(junk.confidence < 70 && junk.confidence > 0);
  const punct = ctcDecode(ctc([[id('?'), 0.8]], C), 1, C, dict);
  assert.ok(Math.abs(punct.confidence - 80) < 1e-3, 'harfsiz satırda tüm karakterlerin ortalaması');
});

test('Boş (tek renkli) satır bantları algılamaya gönderilmez; yakın bantlar birleşir', () => {
  const w = 10, h = 400, rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  const ink = y => { for (let x = 2; x < 6; x++) { const p = (y * w + x) * 4; rgba[p] = rgba[p + 1] = rgba[p + 2] = 0; } };
  ink(50); ink(60); ink(300);
  assert.deepEqual(activeBands(rgba, w, h), [[18, 93], [268, 333]]);
  assert.deepEqual(activeBands(new Uint8ClampedArray(w * h * 4).fill(255), w, h), []);
  ink(150); assert.deepEqual(activeBands(rgba, w, h), [[18, 333]], 'bandGap (96) içindeki bantlar tek çalıştırmada');
});

test('Tanıma planı genişliğe göre sıralar; yalnızca benzer genişlikler (dolgu ≤ %15) aynı gruba girer', () => {
  const boxes = [300, 40, 120, 44, 200, 130, 125].map((w, i) => ({ x: i, y: 0, w, h: 24 }));
  const g = planRecognition(boxes, { ...PADDLE_DEFAULTS, batch: 2 });
  assert.deepEqual(g.map(x => x.map(i => i.box.w)), [[40, 44], [120, 125], [130], [200], [300]]);
  assert.equal(g[0][1].rw, 88);
});

test('Sıkı satır aralığında genişletilmiş kutular çekirdeklerin ortasından ayrılır', () => {
  const a = { x: 0, y: 0, w: 200, h: 40, d: 8 }, b = { x: 50, y: 30, w: 80, h: 34, d: 8 }, c = { x: 400, y: 30, w: 50, h: 30, d: 8 };
  separateLines([a, b, c]);
  assert.equal(a.h, 35); assert.equal(b.y, 35); assert.equal(b.h, 29);
  assert.deepEqual(c, { x: 400, y: 30, w: 50, h: 30, d: 8 }, 'yatayda örtüşmeyen kutu değişmez');
});

/** Sahte ORT/tuval: düz beyaz sayfaya siyah şeritler; algılama her şerit için kutu döndürür, tanıma "HI" der. */
function fakeDeps(onDet) {
  const stripes = [100, 900, 1700, 2500];
  const canvas = (cw, ch) => { let call; return { width: cw, height: ch, getContext: () => ({ clearRect() {}, drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh) { call = { sy, sh, dh }; },
    getImageData(x, y, w, h) { const d = new Uint8ClampedArray(w * h * 4).fill(255); for (let r = 0; r < h; r++) { const iy = call.sy + r * call.sh / call.dh; if (stripes.some(s => iy >= s && iy < s + 20)) for (let c = 0; c < w * 2; c++) if (c % 4 < 3) d[r * w * 4 + c] = 0; } return { data: d }; } }) }; };
  const det = { inputNames: ['x'], outputNames: ['y'], async run(feeds) { const [, , h, w] = feeds.x.dims, prob = new Float32Array(w * h), px = feeds.x.data;
    for (let i = 0; i < w * h; i++) if (px[i] < 0) prob[i] = 0.9; onDet?.(h); return { y: { data: prob } }; } };
  const rec = { inputNames: ['x'], outputNames: ['y'], async run(feeds) { const [n, , , W] = feeds.x.dims, T = W / 8, C = 4, data = new Float32Array(n * T * C);
    for (let k = 0; k < n; k++) { data[(k * T) * C + 1] = 1; data[(k * T + 1) * C + 2] = 1; for (let t = 2; t < T; t++) data[(k * T + t) * C] = 1; } return { y: { data, dims: [n, T, C] } }; } };
  return { ort: { Tensor: class { constructor(type, data, dims) { this.data = data; this.dims = dims; } } }, det, rec, dict: ['H', 'I'], makeCanvas: canvas };
}
test('recognizeImage boş bantları atlar ve şeritleri satır olarak okur', async () => {
  const heights = [], r = await recognizeImage({}, 640, 3000, fakeDeps(h => heights.push(h)));
  assert.equal(r.lines.length, 4); assert.ok(r.lines.every(l => l.text === 'HI'));
  assert.ok(r.stats.detRows < 1200, 'beyaz alanlar algılamaya gönderilmemeli: ' + r.stats.detRows);
  assert.deepEqual(r.lines.map(l => Math.round(l.box.y + l.box.h / 2)), [110, 910, 1710, 2510]);
});
test('recognizeImage iptali algılama adımları arasında yakalar; tanıma çalışmaz', async () => {
  const ac = new AbortController(), deps = fakeDeps(() => ac.abort());
  let recRuns = 0; const run = deps.rec.run; deps.rec.run = (...a) => { recRuns++; return run(...a); };
  await assert.rejects(recognizeImage({}, 640, 3000, deps, {}, ac.signal), { name: 'AbortError' });
  assert.equal(recRuns, 0);
});

test('Şeffaf sayfadaki siyah harfler algılama ve tanıma aşamalarına ulaşır',async()=>{
  const rgba=new Uint8ClampedArray(32*32*4);
  assert.deepEqual(activeBands(rgba,32,32),[]);
  for(let y=4;y<28;y++) rgba[(y*32+8)*4+3]=255;
  assert.deepEqual(activeBands(rgba,32,32),[[0,32]]);
  const deps=fakeDeps(),canvas=deps.makeCanvas;
  deps.makeCanvas=(w,h)=>{
    const x=canvas(w,h).getContext(), read=x.getImageData;
    x.getImageData=(...args)=>{
      const r=read(...args);
      for(let i=0;i<r.data.length;i+=4) if(r.data[i]===255) r.data.fill(0,i,i+4);
      return r;
    };
    return {width:w,height:h,getContext:()=>x};
  };
  const result=await recognizeImage({},640,3000,deps);
  assert.equal(result.lines.length,4);
});

test('dbBoxes, kenara değen ve çapraz bağlanan bölgelerde basit başvuru çözümüyle aynı kutuları verir', () => {
  const reference = (prob, w, h, o = PADDLE_DEFAULTS) => {
    const seen = new Uint8Array(w * h), boxes = [];
    for (let s = 0; s < w * h; s++) {
      if (seen[s] || !(prob[s] > o.thresh)) continue;
      const list = [s]; seen[s] = 1;
      for (const i of list) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const x = i % w + dx, y = Math.floor(i / w) + dy, j = y * w + x;
        if (x >= 0 && x < w && y >= 0 && y < h && !seen[j] && prob[j] > o.thresh) { seen[j] = 1; list.push(j); }
      }
      const xs = list.map(i => i % w), ys = list.map(i => Math.floor(i / w)), x0 = Math.min(...xs), y0 = Math.min(...ys), bw = Math.max(...xs) - x0 + 1, bh = Math.max(...ys) - y0 + 1;
      if (Math.min(bw, bh) < o.minSize) continue;
      let sum = 0; for (let y = y0; y < y0 + bh; y++) for (let x = x0; x < x0 + bw; x++) sum += prob[y * w + x];
      if (sum / (bw * bh) < o.boxThresh) continue;
      const d = bw * bh * o.unclip / (2 * (bw + bh));
      boxes.push({ x: x0 - d, y: y0 - d, w: bw + 2 * d, h: bh + 2 * d, score: sum / (bw * bh), d });
    }
    return boxes;
  };
  let seed = 7, found = 0; const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let round = 0; round < 40; round++) {
    const w = 24 + round, h = 20, prob = new Float32Array(w * h);
    for (let k = 0; k < 6; k++) { const x0 = Math.floor(rand() * w), y0 = Math.floor(rand() * h), bw = 3 + Math.floor(rand() * 9), bh = 3 + Math.floor(rand() * 5);
      for (let y = y0; y < Math.min(h, y0 + bh); y++) for (let x = x0; x < Math.min(w, x0 + bw); x++) prob[y * w + x] = 0.4 + rand() * 0.6; }
    const expected = reference(prob, w, h); found += expected.length;
    assert.deepEqual(dbBoxes(prob, w, h), expected);
  }
  assert.ok(found > 40);
});
