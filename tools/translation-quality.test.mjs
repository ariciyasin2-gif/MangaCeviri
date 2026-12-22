// Çeviri doğrulaması: yarım İngilizce çıktı, Türkçe ekli sözlük terimleri ve istemler. Sahte motorlar; ağ isteği yok.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import '../english-words.js';
import '../translation-contract.js';
import {ClaudeClient, engineFor} from '../claude-client.js';
import {OllamaClient} from '../ollama-client.js';

const C = globalThis.MangaFlowTranslation;
const {issue, settle, normalizeRequest, protectedGlossary, hasTerm, prepareSource} = C;
const check = (source, output, glossary = {}) => {
  const request = normalizeRequest({balloons: [{id: 'a', text: source}], glossary});
  return issue(output, request.balloons[0], protectedGlossary(request));
};
const settled = (source, output, glossary = {}) => settle([output], {balloons: [{id: 'a', text: source}], glossary})[0];

test('Kısa replikte kalan İngilizce kelime ve yarım çeviri başarı sayılmaz', () => {
  const halfEnglish = [
    ["Okay, let's go!", "Tamam, let's go!"],
    ["Okay, let's go!", 'Okay, gidelim!'],
    ['Seriously?', 'Seriously mi?'],
    ['Seriously, what are you doing?', 'Seriously, ne yapıyorsun?'],
    ['What the...?', 'Ne the...?'],
    ['Damn it!', 'Damn!'],
    ["Sorry, I can't.", 'Sorry, yapamam.'],
    ['Thank you!', 'Thank you, sağ ol!'],
    ['Where are you going?', "Here's the translation: Nereye gidiyorsun?"],
  ];
  for (const [source, output] of halfEnglish) {
    assert.equal(check(source, output)?.hard, true, output);
    assert.equal(settled(source, output), null, output);
  }
});

test('Türkçeyle aynı yazılan kelime, ad, terim, ünlem ve istatistik etiketi reddedilmez', () => {
  const correct = [
    // Türkçede de kelime olanlar: on, her, his, not, it, ne, ama, bir, son, can, fire, sus, ok.
    ['Ten!', 'On!'], ['Always, every time.', 'Her zaman, her seferinde.'], ['I have a bad feeling.', 'İçimde kötü bir his var.'],
    ['Take notes. Not now.', 'Not al. Şimdi değil.'], ['Get it, you dog!', 'Al onu, seni it!'], ['What?', 'Ne?'], ['But...', 'Ama...'],
    ['One more!', 'Bir tane daha!'], ['The last one.', 'Son olan.'], ['My soul!', 'Can!'], ['Wastage is high.', 'Fire yüksek.'],
    ['Shut up!', 'Sus!'], ['Arrow!', 'Ok!'],
    // Adlar, cümle ortasındaki özel ad ve tırnak içindeki söz.
    ['Hey, Jinwoo!', 'Hey, Jinwoo!'], ['Chairman Go Gunhee is here.', 'Başkan Go Gunhee burada.'],
    ['We watched Despicable Me.', 'Despicable Me filmini izledik.'], ['Say "please"!', '"Please" de!'],
    // İstatistik etiketleri, ortak ünlemler ve ses taklitleri.
    ['HP 100', 'HP 100'], ['MP: 30/50', 'MP: 30/50'], ['Hey!', 'Hey!'], ['Hmm...', 'Hmm...'], ['Haha!', 'Haha!'], ['Tch.', 'Tch.'], ['Ahhh!', 'Ahhh!'],
    // Büyük harfli Türkçede I noktasızdır: HIM = hım.
    ['Him? Hmm...', 'ONU MU? HIM...'],
  ];
  for (const [source, output] of correct) assert.equal(settled(source, output), output, output);
  assert.equal(settled('Arise!', 'Arise!', {Arise: 'Arise'}), 'Arise!');
  assert.equal(settled('The Shadow Monarch is here.', 'Shadow Monarch burada.', {'Shadow Monarch': 'Shadow Monarch'}), 'Shadow Monarch burada.');
});

test('Cümle başındaki söz ve ünlemler ad sayılıp çıktıda zorlanmaz', () => {
  const names = text => Object.keys(protectedGlossary(normalizeRequest({balloons: [{id: 'a', text}]})));
  for (const text of ["Okay, let's go!", 'Seriously, what are you doing?', 'Well, I guess so.', 'Huh, what?', "Mom, I'm home!", 'Wait... Sorry, I forgot.'])
    assert.deepEqual(names(text), [], text);
  assert.deepEqual(names('Rose, come here!'), ['Rose']);
  assert.deepEqual(names('Hey, Jinwoo!'), ['Jinwoo']);
  assert.deepEqual(names('Where are you going, Jinwoo?'), ['Jinwoo']);
  // Doğru çeviri "Okay" korunmadı diye işaretlenmez.
  assert.equal(check("Okay, let's go!", 'Tamam, gidelim!'), null);
});

test('Sözlük terimi Türkçe ek alınca korunmuş sayılır, gerçekten eksikse işaretlenir', () => {
  const army = {'shadow army': 'gölge ordusu'};
  const inflected = [
    ['Our shadow army is coming.', 'Gölge ordumuz geliyor.', army],
    ['They fear the shadow army.', 'Gölge ordusundan korkuyorlar.', army],
    ['Go to the Hunter!', "Avcı'ya git!", {Hunter: 'Avcı'}],
    ['Give me the book.', 'Kitabı bana ver.', {book: 'kitap'}],
    ['Draw the Sword!', 'Kılıcı çek!', {Sword: 'Kılıç'}],
    ['What color is it?', 'Rengi ne?', {color: 'renk'}],
    ['Protect the city!', 'Şehri koru!', {city: 'şehir'}],
  ];
  for (const [source, output, glossary] of inflected) assert.equal(check(source, output, glossary), null, output);
  const missing = [
    ['Our shadow army is coming.', 'Ordumuz geliyor.', army],
    ['Draw the Sword!', 'Kalkanı çek!', {Sword: 'Kılıç'}],
    ['Where is the horse?', 'Adı ne?', {horse: 'at'}],
  ];
  for (const [source, output, glossary] of missing) assert.match(check(source, output, glossary)?.message ?? '', /sözlük terimi korunmadı/, output);
  assert.equal(hasTerm('Kan kılıçları parladı.', 'Kan Kılıcı'), true);
  assert.equal(hasTerm('Avcılar Birliğimiz', 'Avcılar Birliği'), true);
  assert.equal(hasTerm('Hükümdar geldi.', 'Gölge Hükümdarı'), false);
});

test('OPUS çekimli sözlük terimini kabul eder, parçalı çeviriye düşmez', async () => {
  // translator-providers.js, transformers.js olmadan yüklenir; model sahte bir işlevdir.
  const code = fs.readFileSync(new URL('../translator-providers.js', import.meta.url), 'utf8')
    .replace("import './translation-contract.js';", '')
    .replace(/import \{[^}]+\} from '\.\/vendor\/transformers\.min\.js';/, 'const pipeline = null, MarianTokenizer = null, env = {backends: {onnx: {wasm: {}}}};')
    .replaceAll('import.meta.url', JSON.stringify('file:///mangaflow/'));
  const {OpusTranslator} = await import('data:text/javascript,' + encodeURIComponent(code));
  const opus = new OpusTranslator(), seen = [];
  opus.model = Promise.resolve(async batch => { seen.push(...batch); return batch.map(s => ({translation_text: s === 'Our shadow army is coming.' ? 'Gölge ordumuz geliyor.' : 'parça'})); });
  const r = await opus.translate({balloons: [{id: 'a', text: 'Our shadow army is coming.'}], glossary: {'shadow army': 'gölge ordusu'}});
  assert.deepEqual(r.translations, ['Gölge ordumuz geliyor.']);
  assert.deepEqual(seen, ['Our shadow army is coming.']);
});

test('Claude ve TranslateGemma inceleme istemi terime Türkçe ek eklenebileceğini söyler', async () => {
  const request = {balloons: [{id: '1', text: 'Summon our shadow army!'}], glossary: {'shadow army': 'gölge ordusu'}};
  let body;
  const claude = new ClaudeClient(async (_url, init) => {
    body = JSON.parse(init.body);
    return Response.json({stop_reason: 'end_turn', content: [{type: 'text', text: JSON.stringify({translations: [{id: '1', text: 'Gölge ordumuzu çağır!'}]})}]});
  });
  const r = await claude.translate('test-credential', 'claude-haiku-5-5', request);
  assert.match(body.system, /Turkish suffixes/);
  assert.deepEqual(r.translations, ['Gölge ordumuzu çağır!']);
  assert.equal(engineFor('claude-haiku-5-5').version, 'claude-v3-' + C.PROMPT_VERSION);
  let prompt;
  const gemma = new OllamaClient(async (url, init) => {
    if (url.endsWith('/api/tags')) return Response.json({models: [{name: C.GEMMA_MODEL, digest: 'a'.repeat(64)}]});
    prompt = JSON.parse(init.body).messages[0].content;
    return Response.json({done: true, message: {content: 'Gölge ordumuzu çağır!'}});
  });
  const opts = C.options({translationMode: 'hybrid', ollamaEnabled: true});
  await gemma.refine(request, opts, null, await gemma.describe(opts));
  assert.match(prompt, /Turkish suffixes/);
});

test('OCR düzeltmeleri sıradan kelimenin harflerini değiştirmez ("lien" → "leen" bizden değil)', () => {
  assert.equal(prepareSource('THE BANK PUT A LIEN ON THE HOUSE.'), 'The bank put a lien on the house.');
  assert.equal(prepareSource('LIEN ON THE PROPERTY'), 'Lien on the property');
  assert.equal(prepareSource('AN ALIEN? NIL. SOIL AND OIL.'), 'An alien? Nil. Soil and oil.');
});

test('Belirteçle başlayan unvan çevrilir, tek isimli seslenme korunur',()=>{
  assert.equal(check('The King is coming.','Kral geliyor.'),null);
  assert.equal(check('The King is coming.','The King geliyor.')?.hard,true);
  for(const n of ['Jinwoo!','Minho?'])assert.equal(check(n,n),null,n);
  for(const w of ['Run!','Wait!','Attack!','Seriously?'])assert.equal(check(w,w)?.hard,true,w);
  assert.equal(check('Rose!','Rose!',{Rose:'Rose'}),null);
});

test('İşaret ve tekrar korunur, ondalık ve aralık gösterimleri ayrılır',()=>{
  const issue=(text,tr)=>C.issue(tr,{text},{});
  assert.equal(issue('Lost -10 HP','10 HP kaybettin').hard,true);
  assert.equal(issue('-10 HP +20 MP','+10 HP -20 MP').hard,true);
  assert.equal(issue('HP-10','HP+10').hard,true);
  assert.ok(!issue('HP-10','Can -10'));
  assert.ok(issue('Gain +10 HP','-10 HP kazandın'));
  assert.ok(issue('-10 and +10','-10 ve -10'));
  assert.ok(!issue('Lost -1,200.5 HP','−1.200,5 HP kaybettin'));
  assert.ok(!issue('Find X-10','X 10 bul'));
  assert.ok(!issue('Gain + 10 HP','+10 HP kazan'));
  assert.ok(!issue('Levels 5 -10','5 ile 10 arası seviyeler'));
  assert.ok(!issue('Levels 5-10','5 ile 10 arası seviyeler'));
});

test('Yalnızca addan oluşan balon aynen dönünce eksik sayılmaz; İngilizce kelime yine reddedilir', () => {
  for (const name of ['Jinwoo...', 'Kaiser', 'Seojun', 'Baek Yoonho...']) assert.equal(settled(name, name), name, name);
  for (const same of ['Goblin!', 'Senpai...', 'Golem?']) assert.equal(settled(same, same), same, same);
  for (const word of ['Dodge!', 'Blasphemy!', 'Soldiers', 'Kneel', 'Oaks', 'Shimmering', 'lien', 'Begone, vermin!', 'Jinwoo, run!']) assert.equal(settled(word, word), null, word);
  // Kural yalnızca aynen dönen metin içindir: yarım İngilizce ve sayı değişimi yine yakalanır.
  assert.equal(settled('Jinwoo, wait!', 'Jinwoo, wait!'), null);
  assert.equal(check('Jinwoo 3', 'Jinwoo 5')?.message, 'sayı kayboldu veya tekrarı korunmadı.');
});

test('Sözlük terimi başka kelimenin içinde sayılmaz, Türkçe ekler sayılır', () => {
  const yes = [['Hana gittik.', 'Han'], ['Han’ı gördüm.', 'Han'], ['Avcılardan kaçtı.', 'Avcı'], ['Avcıydı.', 'Avcı'], ['Büyücülükten bıktım.', 'Büyücü'], ['Loncasındakiler', 'Lonca'],
    ['Yükseliyor!', 'Yüksel'], ['Kralımızdı.', 'kral'], ['Seviye 5\'e çıktı.', 'Seviye 5'], ['Rolü aldı.', 'rol'], ['Kitabı ver.', 'kitap'],
    ['Biz avcılarız!', 'Avcı'], ['Biz Gölge Askerleriz!', 'Gölge Asker'], ['Kralken güçlüydü.', 'kral'], ['Canavarlaştı!', 'canavar']];
  const no = [['Şahane bir gün.', 'Han'], ['Bir hane var.', 'Han'], ['Hangi yol?', 'Han'], ['Hançeri al.', 'Han'], ['Başavcı geldi.', 'Avcı'], ['Seviye 50', 'Seviye 5'], ['Manastır orada.', 'mana']];
  for (const [text, term] of yes) assert.equal(hasTerm(text, term), true, text);
  for (const [text, term] of no) assert.equal(hasTerm(text, term), false, text);
});

test('Boş satırlar 64 terimlik sınırdan yemez; denetim ve okuma aynı satırları sayar', () => {
  const raw = '  \n\t\n' + Array.from({length: 64}, (_, i) => 'term' + i + ' = terim' + i).join('\n \n');
  assert.equal(C.glossaryProblem(raw), '');
  assert.equal(Object.keys(C.glossary(raw)).length, 64);
  assert.equal(C.glossary(raw).term63, 'terim63');
});

test('OPUS: modelin aynen döndürdüğü tek kelimelik replik sabit karşılığını alır, diğerleri modele gider', async () => {
  const code = fs.readFileSync(new URL('../translator-providers.js', import.meta.url), 'utf8')
    .replace("import './translation-contract.js';", '')
    .replace(/import \{[^}]+\} from '\.\/vendor\/transformers\.min\.js';/, 'const pipeline = null, MarianTokenizer = null, env = {backends: {onnx: {wasm: {}}}};')
    .replaceAll('import.meta.url', JSON.stringify('file:///mangaflow/'));
  const {OpusTranslator} = await import('data:text/javascript,' + encodeURIComponent(code));
  const opus = new OpusTranslator(), seen = [];
  opus.model = Promise.resolve(async batch => { seen.push(...batch); return batch.map(s => ({translation_text: s === 'He is behind you!' ? 'Arkanda!' : s})); });
  const balloons = ['Dodge! He is behind you!', 'YIKES...', 'Blasphemy!'].map((text, i) => ({id: String(i), text: prepareSource(text)}));
  const r = await opus.translate({balloons, glossary: {}});
  assert.deepEqual(r.translations, ['Kaçın! Arkanda!', 'Eyvah...', null]);
  assert.deepEqual(seen.sort(), ['Blasphemy!', 'He is behind you!']);
  // Kullanıcının sözlüğü sabit karşılıktan önce gelir.
  assert.deepEqual((await opus.translate({balloons: [{id: 'a', text: 'Dodge!'}], glossary: {Dodge: 'Sıyrıl'}})).translations, ['Sıyrıl!']);
});

test('Ek denetimi uzun ve yanıltıcı metinde donmaz; gerçek ek zincirleri kabul edilmeyi sürdürür', () => {
  for (const ending of ['lerinkinden', 'larımızdan', 'cılıktan', 'laşıyor', 'ymışsınız', 'ndekiler', 'yacağım']) assert.equal(hasTerm('avcı' + ending + ' geldi', 'avcı'), true, ending);
  const attacks = [];
  for (const unit of ['ını', 'ın', 'ı', 'a', 'lar', 'yı', 'nda', 'cı', "'ı", 'ın ', 'avcıq ', 'avcıını ', "avcı'q", '\u0307ı'])
    for (const size of [40, 5000]) for (const end of ['q', '']) attacks.push('avcı' + unit.repeat(Math.ceil(size / unit.length)).slice(0, size) + end);
  hasTerm('avcı', 'avcı'); // derleme süresi ölçüme girmesin
  const start = performance.now();
  for (const text of attacks) { hasTerm(text, 'avcı'); hasTerm(text, 'ı'); }
  const ms = performance.now() - start;
  assert.ok(ms < 50, attacks.length * 2 + ' denetim ' + ms.toFixed(1) + ' ms sürdü');
  assert.equal(hasTerm('avcı' + 'ını'.repeat(1666) + 'q', 'avcı'), false);
});
