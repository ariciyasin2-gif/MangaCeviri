import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {indexedDB} from 'fake-indexeddb';

// content.js, english-words.js ile (eklentideki sıra) ya da onsuz yüklenir.
function load(words) {
  const ctx = {console, crypto, TextEncoder, AbortController, DOMException, indexedDB, setTimeout, clearTimeout, performance};
  for (const f of [...(words ? ['english-words'] : []), 'translation-contract', 'overlay-renderer', 'content-store', 'content']) {
    const code = fs.readFileSync(new URL('../' + f + '.js', import.meta.url), 'utf8');
    vm.runInNewContext(code.replace('  start();', '  globalThis.api={Cache,Pipeline,groupLines,dedupeBubbles,sortReadingOrder};'), ctx);
  }
  return ctx;
}
const ctx = load(true), bare = load(false);
// Pipeline.readImage ile aynı sıra: satır tekrarı → gruplama → balon tekrarı. Sonuç başka bağlamdan gelir, diziye kopyalanır.
const balloons = (lines, api = ctx.api) => [...api.dedupeBubbles(api.groupLines(api.dedupeBubbles(lines))).map(b => b.text)];
const L = (text, x, y, w, confidence = 95, h = 26) => ({text, confidence, box: {x, y, w, h}});

// Her satır tek başına, 100 px arayla: [metin, güven, gerçek replik mi].
const SHORT = [
  ['HUH?', 47, true], ['NNN', 64, false], ['WHAT?!', 55, true], ['NO!', 46, true], ['ES', 58, false], ['OH...', 49, true],
  ['HEY!', 48, true], ['mtat', 60, false], ['RUN!', 47, true], ['WAIT', 55, true], ['ILL', 60, false], ['UGH', 52, true],
  ['HUH ?', 60, true], ['III', 62, false], ['N-NO!', 60, true], ['I I', 60, false], ['NOOO!', 58, true], ['TO?', 60, false],
  ['OH, NO!', 58, true], ['IIN.', 60, false], ['WHAT IS IT?', 60, true], ['NO', 47, false], ['MOVE!', 61, true], ['HUH?', 40, false],
  ['HuH?', 60, true], ["I'M FINE.", 60, true], ['CaN A', 52, false], ['Hmm...', 64, true], ['SENPAI!', 60, true],
];
const shortPage = () => [
  ...SHORT.map(([text, confidence], i) => L(text, 100, i * 100, Math.max(40, text.length * 16), confidence)),
  // core-test.cjs'teki çizim gürültüsü: uzun, ince çizgiden okunan "CaN A |".
  L('CaN A |', 500, 300, 90, 47, 180),
];

test('Düşük güvenli kısa gerçek replikler kalır, çizim gürültüsü elenir', () => {
  assert.deepEqual(balloons(shortPage()), SHORT.filter(s => s[2]).map(s => s[0]));
});

test('english-words.js yüklenmese de ünlemler kalır, gürültü yine elenir', () => {
  // Yalnız sözlükte bulunan "MOVE", "FINE" tanınmaz; ünlem listesi ve iki harfli kelimeler çalışır.
  const expected = SHORT.filter(s => s[2] && !['MOVE!', "I'M FINE."].includes(s[0])).map(s => s[0]);
  assert.deepEqual(balloons(shortPage(), bare.api), expected);
});

test('Durum penceresi satır satır ayrılır, satırlar yukarıdan aşağı ve soldan sağa sıralanır', () => {
  const lines = [
    L('[STATUS]', 330, 100, 140, 96, 28),
    L('NAME: SUNG JINWOO', 80, 150, 260), L('LEVEL: 32', 440, 150, 140),
    L('JOB: NONE', 80, 190, 130), L('FATIGUE: 0', 440, 190, 150),
    L('TITLE: WOLF SLAYER', 80, 230, 270),
    // Etiket ve değer ayrı kutu; değer yalnız sayı.
    L('HP', 80, 280, 40, 66), L('12,345/12,345', 200, 280, 200),
    L('MP', 80, 320, 40, 93), L('1,234/1,234', 200, 320, 170),
    // Aynı kutuda iki değer: harf oranı düşük, eskiden tümden atılıyordu.
    L('STR: 45  AGI: 30', 80, 370, 250),
    L('VIT: 30', 80, 410, 100), L('INT: 25', 260, 410, 100, 62),
    L('Remaining points:', 80, 450, 240), L('0', 360, 450, 16),
  ];
  const out = ctx.api.dedupeBubbles(ctx.api.groupLines(ctx.api.dedupeBubbles(lines)));
  assert.deepEqual([...out.map(b => b.text)], ['[STATUS]', 'NAME: SUNG JINWOO', 'LEVEL: 32', 'JOB: NONE', 'FATIGUE: 0', 'TITLE: WOLF SLAYER',
    'HP 12,345/12,345', 'MP 1,234/1,234', 'STR: 45 AGI: 30', 'VIT: 30', 'INT: 25', 'Remaining points: 0']);
  const hp = out.find(b => b.text.startsWith('HP'));
  assert.deepEqual([hp.lineCount, {...hp.box}], [2, {x: 80, y: 280, w: 320, h: 26}]);
});

test('Etiket ve değer sütunları satır bazında eşleşir, sütunlar kendi içinde birleşmez', () => {
  const lines = [
    L('NAME:', 80, 900, 80), L('SUNG JINWOO', 260, 900, 170),
    L('JOB:', 80, 940, 60), L('NONE', 260, 940, 70),
    L('TITLE:', 80, 980, 90), L('WOLF SLAYER', 260, 980, 170),
    L('LEVEL:', 80, 1020, 90), L('32', 260, 1020, 30),
  ];
  assert.deepEqual(balloons(lines), ['NAME: SUNG JINWOO', 'JOB: NONE', 'TITLE: WOLF SLAYER', 'LEVEL: 32']);
});

test('Görev penceresi: sayı etiketine bağlanır, açıklama cümlesi kendi içinde birleşir', () => {
  const lines = [
    L('[Quest] Daily training', 80, 600, 300), L('0/100', 430, 600, 80),
    L('- Push-ups: [0/100]', 100, 640, 250),
    L('Sit-ups', 100, 680, 100), L('0/100', 380, 680, 80),
    L('Running', 100, 720, 110), L('0/10km', 380, 720, 90),
    L('Caution! Failure to complete the daily', 80, 760, 420), L('quest will result in a penalty.', 110, 790, 360),
  ];
  assert.deepEqual(balloons(lines), ['[Quest] Daily training 0/100', '- Push-ups: [0/100]', 'Sit-ups 0/100', 'Running 0/10km',
    'Caution! Failure to complete the daily quest will result in a penalty.']);
});

test('Kutucuklu durum: altındaki sayı etiketine bağlanır, alt satırın etiketine taşmaz', () => {
  const lines = [
    L('STRENGTH', 100, 100, 130), L('45', 150, 130, 30), L('AGILITY', 300, 100, 110), L('30', 340, 130, 30),
    L('VITALITY', 100, 175, 120), L('30', 150, 205, 30), L('SENSE', 300, 175, 90), L('25', 335, 205, 30),
  ];
  assert.deepEqual(balloons(lines), ['STRENGTH 45', 'AGILITY 30', 'VITALITY 30', 'SENSE 25']);
});

test('Sayı tek başına balon olmaz; çizgiden okunan tek rakam repliğe yapışmaz', () => {
  const lines = [
    // Sahipsiz sayılar; "1OO", "O/1OO" rakam yanında O okunmuş sayıdır, eskiden çeviriye gidiyordu.
    L('1234', 300, 100, 80), L('1OO', 300, 300, 60), L('O/1OO', 300, 500, 90), L('12,345/12,345', 300, 700, 200),
    // Balon kenarı ya da kuyruğundaki çizgi "1" okunur: güçlü etiket olmadan repliğe eklenmez.
    L('I WILL KILL YOU', 100, 900, 220), L('1', 330, 900, 12, 90), L('RIGHT NOW!', 130, 930, 160),
    L('GET OUT!', 500, 1100, 120), L('1', 555, 1130, 10, 90),
    // Balon içinde kendi satırındaki sayı repliğin parçasıdır.
    L('I GOT', 150, 1100, 90), L('100', 165, 1130, 60), L('POINTS!', 140, 1160, 110),
  ];
  assert.deepEqual(balloons(lines), ['I WILL KILL YOU RIGHT NOW!', 'I GOT 100 POINTS!', 'GET OUT!']);
});

test('Yanında uzun balon olsa da iki sütunlu durum satırları satır satır okunur', () => {
  const lines = [
    L('WHAT', 60, 140, 90), L('IS', 75, 170, 60), L('THIS', 65, 200, 80), L('WINDOW', 55, 230, 100), L('SUPPOSED', 50, 260, 110), L('TO BE?!', 58, 290, 95),
    L('NAME: SUNG JINWOO', 300, 150, 260), L('LEVEL: 32', 600, 150, 140), L('JOB: NONE', 300, 190, 130), L('FATIGUE: 0', 600, 190, 150),
  ];
  assert.deepEqual(balloons(lines), ['WHAT IS THIS WINDOW SUPPOSED TO BE?!', 'NAME: SUNG JINWOO', 'LEVEL: 32', 'JOB: NONE', 'FATIGUE: 0']);
});

test('Okuma sırası: uzun öğenin yanındaki ızgara satır satır, tek satırlık komşular eskisi gibi x sırasıyla', () => {
  const {sortReadingOrder} = ctx.api;
  const it = (id, x, y, w, h) => ({id, box: {x, y, w, h}});
  const order = (items, rtl) => [...sortReadingOrder(items, rtl).map(i => i.id)].join('');
  // Solda (RTL'de sağda) uzun balon, yanında 2×2 kısa öğe.
  const grid = [it('T', 20, 100, 120, 300), it('a', 300, 110, 100, 30), it('b', 500, 112, 100, 30), it('c', 300, 160, 100, 30), it('d', 500, 158, 100, 30)];
  assert.equal(order(grid), 'Tabcd');
  const mirrored = grid.map(i => it(i.id, 700 - i.box.x - i.box.w, i.box.y, i.box.w, i.box.h));
  assert.equal(order(mirrored, true), 'Tabcd');
  // Komşular tek satırsa ya da uzun öğe ortadaysa sıra değişmez (x sırası).
  assert.equal(order([it('T', 20, 100, 120, 300), it('b', 500, 115, 100, 30), it('a', 300, 110, 100, 30)]), 'Tab');
  assert.equal(order([it('T', 400, 100, 120, 300), it('a', 300, 110, 100, 30), it('c', 600, 160, 100, 30), it('b', 100, 162, 100, 30)]), 'baTc');
});

test('Sıradan balonlar bölünmez (iki nokta, köşeli başlık ve yan yana balonlar dahil)', () => {
  const lines = [
    L("I CAN'T BELIEVE", 100, 100, 200), L('YOU ACTUALLY', 115, 130, 170), L('DID THAT.', 130, 160, 140),
    L('WHERE ARE', 100, 400, 140), L('YOU GOING?', 95, 430, 150), L('HOME.', 420, 400, 90), L('WHY?', 425, 430, 80),
    L('THE RULE IS SIMPLE:', 80, 700, 260), L('WHOEVER LOSES', 110, 730, 200), L('DIES.', 170, 760, 80),
    L('REMEMBER THIS: NO', 90, 1000, 240), L('ONE ESCAPES.', 125, 1030, 170),
    L('[NOTICE]', 150, 1300, 120), L('You have completed', 100, 1335, 220), L('the daily quest.', 115, 1365, 190),
  ];
  assert.deepEqual(balloons(lines), ["I CAN'T BELIEVE YOU ACTUALLY DID THAT.", 'WHERE ARE YOU GOING?', 'HOME. WHY?',
    'THE RULE IS SIMPLE: WHOEVER LOSES DIES.', 'REMEMBER THIS: NO ONE ESCAPES.', '[NOTICE] You have completed the daily quest.']);
});

test('Durum penceresi çeviriye satır satır gider, yalnız sayı içeren balon gönderilmez', async () => {
  const {Cache, Pipeline} = ctx.api;
  ctx.fetch = async () => { throw Error('ağ yok'); };
  ctx.chrome = {runtime: {sendMessage: async () => ({ok: true, result: 'data:image/png;base64,AAAA'})}};
  const lines = [L('[STATUS]', 330, 100, 140), L('HP', 80, 150, 40), L('12,345/12,345', 200, 150, 200),
    L('MP', 80, 190, 40), L('1,234/1,234', 200, 190, 170), L('Remaining points:', 80, 230, 240), L('0', 360, 230, 16)];
  const engine = {id: 'opus', model: 'test', version: 'test'}, cache = new Cache(crypto.randomUUID()), sent = [];
  const pipeline = new Pipeline({cache, settings: {glossary: {}},
    ocr: {version: 'test', recognize: async () => ({width: 800, height: 800, lines})},
    translator: {describe: async () => ({engine, warnings: []}), translate: async r => {
      sent.push(...r.balloons.map(b => b.text));
      return {translations: r.balloons.map(() => 'Türkçe satır'), engine, warnings: [], metrics: {}};
    }}});
  const result = await pipeline.process({src: 'https://example.test/status.png', naturalWidth: 800, naturalHeight: 800}, new AbortController().signal);
  assert.deepEqual([...result.map(b => b.text)], ['[STATUS]', 'HP 12,345/12,345', 'MP 1,234/1,234', 'Remaining points: 0']);
  assert.equal(sent.length, 4);
  assert.ok(sent.every(t => /\p{L}/u.test(t)), sent.join(' | '));
  await cache.close();
});

test('Uzun, tekrarlı durum satırı kalıbı yavaşlatmaz (ReDoS)', () => {
  const lines = [L('HP: 1 '.repeat(24) + '!', 20, 20, 1400), L('STR: 4 '.repeat(14) + 'x', 20, 80, 1400)];
  const started = performance.now();
  balloons(lines);
  assert.ok(performance.now() - started < 200, 'gruplama 200 ms içinde bitmeli');
});
