import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const context = {};
vm.runInNewContext(readFileSync(new URL('../overlay-renderer.js', import.meta.url), 'utf8'), context);
const {balloonColors} = context.MangaFlowOverlay;

function rgba(width, height, colorAt) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = (y * width + x) * 4, [r, g, b] = colorAt(x, y);
    data[p] = r; data[p + 1] = g; data[p + 2] = b; data[p + 3] = 255;
  }
  return data;
}

test('sakin iki tonlu balon kenarlarından yumuşak CSS gradient çıkarır', () => {
  const width = 128, height = 96;
  const pixels = rgba(width, height, x => { const v = Math.round(238 - x * 18 / (width - 1)); return [v, v, v]; });
  const result = balloonColors(pixels, width, height);
  assert.match(result.background, /^linear-gradient\(90deg, #[\da-f]{6}, #[\da-f]{6}\)$/i);
  assert.ok(result.bg);
});

test('düz veya kenarları karmaşık zeminlerde gradient eklemez', () => {
  const width = 128, height = 96;
  const solid = rgba(width, height, () => [235, 234, 230]);
  assert.equal(balloonColors(solid, width, height).background, undefined);
  const textured = rgba(width, height, (x, y) => ((x + y) % 2 ? [220, 220, 220] : [242, 242, 242]));
  assert.equal(balloonColors(textured, width, height).background, undefined);
});

// Yazı tipinden bağımsız ölçüm: her karakter 0,6 em. Kutu yerleşimi platformdan bağımsız sınanır.
class FakeCanvas {
  getContext() {
    return {font: '', measureText(text) { return {width: [...text].length * parseFloat(/([\d.]+)px/.exec(this.font)[1]) * 0.6}; }};
  }
}
const scope = {OffscreenCanvas: FakeCanvas};
vm.runInNewContext(readFileSync(new URL('../overlay-renderer.js', import.meta.url), 'utf8'), scope);
const {layoutBalloons, imageGeometry, hyphenate} = scope.MangaFlowOverlay;
const OPTIONS = {lo: 4, hi: 40, readable: 10};
const STYLE = {weight: 700, italic: false};
const whole = (W, H) => ({W, H, x0: 0, y0: 0, x1: W, y1: H});
const balloon = (box, text, source) => ({box, text, source, style: STYLE, font: 'Test'});

test('Türkçe heceleme hece sınırında böler, satır başı veya sonunda tek harf bırakmaz', () => {
  const syllables = word => hyphenate(word).split('\u00ad');
  assert.deepEqual(syllables('anlayamıyorum'), ['an', 'la', 'ya', 'mı', 'yo', 'rum']);
  assert.deepEqual(syllables('Türkçe'), ['Türk', 'çe']);
  assert.deepEqual(syllables('kontrol'), ['kont', 'rol']);
  assert.deepEqual(syllables('saat'), ['sa', 'at']);
  assert.deepEqual(syllables('İSTANBUL'), ['İS', 'TAN', 'BUL']);
  assert.deepEqual(syllables('ama'), ['ama']);
  assert.deepEqual(syllables("Ali'nin"), ["Ali'nin"]);
});

test('Dar balondaki uzun kelime hecelenir; yazı en küçük boyuta inmez', () => {
  const box = {x: 0.4, y: 0.1, w: 0.06, h: 0.3};
  const [result] = layoutBalloons([balloon(box, 'Anlayamıyorum', 'I GET IT')], whole(800, 600), [box], OPTIONS);
  // Bölünmeden en fazla 5 px olurdu; tek tireyle iki satır 11 px'e sığar. Kutu büyümez.
  assert.equal(result.size, 11);
  assert.equal(result.text, 'An\u00adla\u00adya\u00admı\u00adyo\u00adrum');
  assert.ok(Math.abs(result.w - 0.06 * 800 * 1.12) < 0.01, 'kutu büyümemeli: ' + result.w);
});

test('Küçük balondaki uzun çeviri için kutu görsel içinde ve komşuya girmeden büyür', () => {
  const own = {x: 0.1, y: 0.1, w: 0.1, h: 0.04}, neighbour = {x: 0.3, y: 0.1, w: 0.1, h: 0.05};
  const text = 'Bunu gerçekten yapabileceğimizi düşünüyor musun?';
  const [a, b] = layoutBalloons([balloon(own, text, 'NO WAY!'), balloon(neighbour, text, 'REALLY?')], whole(800, 600), [own, neighbour], OPTIONS);
  for (const box of [a, b]) assert.ok(box.size >= 10, 'okunaklı boyut: ' + box.size);
  // Özgün kutu (OCR + pay) kapsanır, büyüme %40 ile sınırlı ve iki komşunun arasındaki orta çizgi (x = 200) aşılmaz.
  assert.ok(a.x <= 75.2 && a.x + a.w >= 164.8 && a.y <= 57.12 && a.y + a.h >= 86.88, JSON.stringify(a));
  assert.ok(a.w <= 89.6 * 1.4 + 0.01 && a.h <= 29.76 * 1.4 + 0.01, JSON.stringify(a));
  assert.ok(a.x + a.w <= 200 && b.x >= 200, JSON.stringify([a, b]));
});

test('Görsel kenarındaki kutu görünen alana kırpılır, büyüyen kutu dışarı taşmaz', () => {
  const edge = {x: 0, y: 0.5, w: 0.1, h: 0.04}, corner = {x: 0.9, y: 0.96, w: 0.1, h: 0.04};
  const [grown, short] = layoutBalloons([balloon(edge, 'Bekle beni, hemen geliyorum!', 'WAIT!'), balloon(corner, 'Dur!', 'STOP!')], whole(800, 600), [edge, corner], OPTIONS);
  for (const result of [grown, short]) {
    assert.ok(result.x >= 0 && result.y >= 0 && result.x + result.w <= 800 && result.y + result.h <= 600, JSON.stringify(result));
  }
  assert.ok(grown.size >= 10, 'okunaklı boyut: ' + grown.size);
});

test('Elle girilen satır sonları satır sayısına katılır', () => {
  const box = {x: 0.1, y: 0.1, w: 0.2, h: 0.05};
  const [result] = layoutBalloons([balloon(box, 'Evet\nhayır\nbelki', 'YES')], whole(800, 600), [box], OPTIONS);
  assert.equal(result.text, 'Evet\nhayır\nbelki');
  assert.ok(3 * result.size * 1.15 <= result.h - 2 * result.py + 0.01, JSON.stringify(result));
});

const computed = (extra = {}) => ({
  borderLeftWidth: '0px', borderRightWidth: '0px', borderTopWidth: '0px', borderBottomWidth: '0px',
  paddingLeft: '0px', paddingRight: '0px', paddingTop: '0px', paddingBottom: '0px',
  boxSizing: 'content-box', width: '400px', height: '300px', objectFit: 'fill', objectPosition: '50% 50%', ...extra
});
const frame = {borderLeftWidth: '7px', borderRightWidth: '7px', borderTopWidth: '7px', borderBottomWidth: '7px',
  paddingLeft: '30px', paddingRight: '10px', paddingTop: '20px', paddingBottom: '5px'};
const pick = ({left, top, width, height, W, H, ox, oy}) => ({left, top, width, height, W, H, ox, oy});

test('Kutular kenarlık ve iç boşluğu atlayıp görselin içerik kutusuna yerleşir (ölçekli dönüşümde de)', () => {
  const natural = {naturalWidth: 800, naturalHeight: 600};
  const expected = {left: 137, top: 77, width: 400, height: 300, W: 400, H: 300, ox: 0, oy: 0};
  assert.deepEqual(pick(imageGeometry({left: 100, top: 50, width: 454, height: 339}, computed(frame), natural)), expected);
  assert.deepEqual(pick(imageGeometry({left: 100, top: 50, width: 454, height: 339}, computed({...frame, boxSizing: 'border-box', width: '454px', height: '339px'}), natural)), expected);
  // transform: scale(0.5): ekrandaki kutu yarı boyda, kenarlık ve iç boşluk da yarıya iner.
  assert.deepEqual(pick(imageGeometry({left: 100, top: 50, width: 227, height: 169.5}, computed(frame), natural)),
    {left: 118.5, top: 63.5, width: 200, height: 150, W: 200, H: 150, ox: 0, oy: 0});
});

test('object-fit çizim alanı ve px/calc object-position doğru çözülür', () => {
  const natural = {naturalWidth: 400, naturalHeight: 200};
  const at = (style, width, height) => pick(imageGeometry({left: 0, top: 0, width, height}, computed({width: width + 'px', height: height + 'px', ...style}), natural));
  assert.deepEqual(at({objectFit: 'contain'}, 600, 600), {left: 0, top: 0, width: 600, height: 600, W: 600, H: 300, ox: 0, oy: 150});
  assert.deepEqual(at({objectFit: 'cover', objectPosition: '0px 0px'}, 300, 300), {left: 0, top: 0, width: 300, height: 300, W: 600, H: 300, ox: 0, oy: 0});
  assert.deepEqual(at({objectFit: 'cover', objectPosition: 'calc(100% - 10px) 25%'}, 300, 300), {left: 0, top: 0, width: 300, height: 300, W: 600, H: 300, ox: -310, oy: 0});
  assert.deepEqual(at({objectFit: 'none'}, 300, 300), {left: 0, top: 0, width: 300, height: 300, W: 400, H: 200, ox: -50, oy: 50});
});
