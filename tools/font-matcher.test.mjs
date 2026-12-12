import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createCanvas, GlobalFonts, loadImage} from '@napi-rs/canvas';
import '../font-matcher.js';

const {match} = globalThis.MangaFlowFontMatcher;
globalThis.OffscreenCanvas = createCanvas;

const families = ['Bangers', 'Bungee', 'Comic Relief', 'Kalam', 'Patrick Hand'];
const aliases = families.map(family => 'MangaFlow Test ' + family);
for (const [i, family] of families.entries()) {
  const file = family.replaceAll(' ', '') + '-Regular.woff2';
  const url = new URL('../assets/fonts/' + file, import.meta.url);
  const key = GlobalFonts.registerFromPath(fileURLToPath(url), aliases[i]);
  assert.ok(key, 'Font yüklenmeli: ' + file);
}

function line(family, text, {fill = '#141414', bg = '#ffffff', outline} = {}) {
  const ctx = createCanvas(384, 64).getContext('2d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 384, 64);
  ctx.font = `28px "${family}"`;
  const width = ctx.measureText(text).width;
  if (width > 358) ctx.font = `${Math.floor(28 * 358 / width)}px "${family}"`;
  if (outline) {
    ctx.lineWidth = 4;
    ctx.strokeStyle = outline;
    ctx.strokeText(text, 9, 37);
  }
  ctx.fillStyle = fill;
  ctx.fillText(text, 9, 37);
  return {text, imageData: ctx.getImageData(0, 0, 384, 64), inkColors: {fill, outline}};
}

test('Paketli beş manga fontunu gerçek raster satırdan ayırır', () => {
  for (const family of aliases) {
    assert.equal(match([line(family, 'SHADOWS RISE AGAIN')], aliases), family);
  }
});

test('Açık dolgu ve kontur farklı olduğunda dolgunun harf biçimini kullanır', () => {
  const sample = line(aliases[0], 'WAIT FOR ME!', {fill: '#ffc62b', outline: '#121212'});
  const lightOnDark = line(aliases[4], 'Stand behind me!', {fill: '#f9f9f9', bg: '#141414'});
  assert.equal(match([sample], aliases), aliases[0]);
  assert.equal(match([lightOnDark], aliases), aliases[4]);
});

test('Yakın OCR kırpıntısında sıkıştırılmış ve küçültülmüş kalın fontları ayırır', async () => {
  const text = 'SHADOWS RISE AGAIN';
  for (const family of aliases.slice(0, 2)) {
    const canvas = createCanvas(800, 140), ctx = canvas.getContext('2d');
    ctx.fillStyle = '#f9f8f0';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.font = `56px "${family}"`;
    ctx.fillStyle = '#111127';
    ctx.fillText(text, 25, 95);
    const m = ctx.measureText(text);
    const x = Math.floor(25 - m.actualBoundingBoxLeft - 7), y = Math.floor(95 - m.actualBoundingBoxAscent - 5);
    const w = Math.ceil(m.actualBoundingBoxLeft + m.actualBoundingBoxRight + 14);
    const h = Math.ceil(m.actualBoundingBoxAscent + m.actualBoundingBoxDescent + 10);
    const scale = Math.min(0.52, 384 / w, 64 / h);
    const crop = createCanvas(Math.floor(w * scale), Math.floor(h * scale));
    const sample = crop.getContext('2d');
    sample.drawImage(await loadImage(canvas.toBuffer('image/jpeg', 0.75)), x, y, w, h, 0, 0, crop.width, crop.height);
    assert.equal(match([{text, imageData: sample.getImageData(0, 0, crop.width, crop.height)}], aliases), family);
  }
});

test('Katalog dışı, kısa, düşük kontrastlı ve OCR metni uyuşmayan satırlarda karar vermez', () => {
  const plain = line('Georgia', 'SHADOWS RISE AGAIN');
  const tooShort = line(aliases[0], 'Go!');
  const faded = line(aliases[0], 'SHADOWS RISE AGAIN', {fill: '#f5f5f5'});
  const mismatched = {...line(aliases[0], 'WAIT FOR THE SIGNAL'), text: 'MORNING SUNLIGHT'};
  for (const [issue, sample] of Object.entries({plain, tooShort, faded, mismatched})) {
    assert.equal(match([sample], aliases), null, issue);
  }
});

test('Aynı yüzü gösteren farklı adaylar arasında güvenilir bir tercih yapmaz', () => {
  const sample = line(aliases[0], 'SHADOWS RISE AGAIN');
  const url = new URL('../assets/fonts/Bangers-Regular.woff2', import.meta.url);
  const alias = 'MangaFlow Duplicate Bangers';
  GlobalFonts.registerFromPath(fileURLToPath(url), alias);
  assert.equal(match([sample], [aliases[0], alias]), null);
});

test('Eşleştirici cihazda bulunan ek yerel font adaylarını da değerlendirir', () => {
  const file = new URL('../assets/fonts/Bangers-Regular.woff2', import.meta.url);
  const family = 'MangaFlow Local System Candidate';
  assert.ok(GlobalFonts.registerFromPath(fileURLToPath(file), family));
  globalThis.MangaFlowFonts = {systemCandidates: () => [{name: family, family, system: true}]};
  try { assert.equal(match([line(family, 'SHADOWS RISE AGAIN')], []), family); }
  finally { delete globalThis.MangaFlowFonts; }
});
