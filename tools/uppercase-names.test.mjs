import test from 'node:test';
import assert from 'node:assert/strict';
import '../english-words.js';
import '../translation-contract.js';

const {prepareSource, protectedGlossary, normalizeRequest} = globalThis.MangaFlowTranslation;

test('Tümü büyük harfli balondaki kişi adları büyük harfle başlar ve korunur', () => {
  const cases = [
    ['WHERE ARE YOU GOING, JINWOO?', 'Where are you going, Jinwoo?'],
    ['I MET BAEK YOONHO YESTERDAY.', 'I met Baek Yoonho yesterday.'],
    ['KANG TAESHIK IS A MURDERER.', 'Kang Taeshik is a murderer.'],
    ['I WILL GIVE IT TO JINWOO.', 'I will give it to Jinwoo.'],
    ["SUNG JINWOO'S POWER IS OVERWHELMING.", "Sung Jinwoo's power is overwhelming."],
    ['WHERE IS MINHO?', 'Where is Minho?'],
  ];
  for (const [raw, expected] of cases) assert.equal(prepareSource(raw), expected, raw);
  const glossary = protectedGlossary(normalizeRequest({balloons: [{id: 'a', text: prepareSource('I WILL GIVE IT TO JINWOO.')}]}));
  assert.equal(glossary.Jinwoo, 'Jinwoo');
});

test('Sıradan, çekimli ve nadir kelimeler ad sayılmaz', () => {
  const cases = [
    ['THE NECROMANCER AWAKENED HIS SHADOWS.', 'The necromancer awakened his shadows.'],
    ['HE KILLED THREE GOBLINS.', 'He killed three goblins.'],
    ['IT WAS GLITTERING AND SHIMMERING.', 'It was glittering and shimmering.'],
    ['THE DUNGEON COLLAPSES! RUN!', 'The dungeon collapses! Run!'],
    ["UGH... I DONT WANNA DIE.", "Ugh... I dont wanna die."],
    ['HMPH. WHATEVER, IDIOT.', 'Hmph. Whatever, idiot.'],
    ['AAARGH! NOOOO!', 'Aaargh! Noooo!'],
    ["DON'T UNDERESTIMATE ME, WEAKLING!", "Don't underestimate me, weakling!"],
  ];
  for (const [raw, expected] of cases) assert.equal(prepareSource(raw), expected, raw);
});

test('Karışık harfli metin değişmez', () => {
  assert.equal(prepareSource('The necromancer met Jinwoo.'), 'The necromancer met Jinwoo.');
});

test('Sık geçen manga kelimeleri ad sanılmaz: küçük harfe iner ve sözlüğe girmez', () => {
  const cases = [
    ['YOU BRAT!', 'You brat!'], ['KILL GOBLINS FIRST.', 'Kill goblins first.'], ['I TRIED TO APPEASE THEM.', 'I tried to appease them.'],
    ['LOOK, WEREWOLVES!', 'Look, werewolves!'], ['DODGE! NOW!', 'Dodge! Now!'], ['CALL THE BUTLER, EMPRESS.', 'Call the butler, empress.'],
  ];
  for (const [raw, expected] of cases) {
    const text = prepareSource(raw);
    assert.equal(text, expected);
    assert.deepEqual(Object.keys(protectedGlossary(normalizeRequest({balloons: [{id: 'a', text}]}))), [], raw);
  }
});

test('Cümle başındaki fiil ada, seslenilen sıradan kelime özel ada dönüşmez', () => {
  const names = raw => Object.keys(protectedGlossary(normalizeRequest({balloons: [{id: 'a', text: prepareSource(raw)}]})));
  assert.deepEqual(names('GIVE JINWOO THE POTION.'), ['Jinwoo']);
  assert.deepEqual(names('SAVE HAEIN!'), ['Haein']);
  assert.deepEqual(names('SOLDIERS, ATTACK!'), []);
  assert.deepEqual(names('DOCTOR, PLEASE HELP HER.'), []);
  assert.deepEqual(names('ROSE, COME HERE!'), ['Rose']);
  assert.deepEqual(names('BAEK YOONHO IS HERE.'), ['Baek Yoonho']);
});
