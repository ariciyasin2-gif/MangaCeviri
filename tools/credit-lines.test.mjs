import test from 'node:test';
import assert from 'node:assert/strict';
import '../translation-contract.js';

const {isCredit} = globalThis.MangaFlowTranslation;

test('Çeviri grubu imzaları ve site adresleri tanınır (gerçek OCR çıktıları dahil)', () => {
  for (const t of ['PR leafsky', 'Ts kaiser', 'QC', 'RD', 'TL: Kaiser', 'Translated by Rue', 'Proofreader: Oaks', 'Asura.gg/discord Asurascans.com', 'Asurascans.com', '|Asurascans.com', 'Join us at discord.gg/abc'])
    assert.equal(isCredit(t), true, t);
});

test('Konuşma balonları imza sayılmaz', () => {
  for (const t of ['Raw meat', 'Cleaning up', 'Edited by', 'QC done fast?', 'TS?', 'PRESS IT', 'Oaks', 'I sent it to the website yesterday.',
    'Read it on the official site, Asurascans.com is not ours, we have to go now', 'TRANSLATE THIS FOR ME', 'Editor Kim is here'])
    assert.equal(isCredit(t), false, t);
});

test('İmza sayfasında görevlerin altındaki takma adlar da imzadır; konuşma ve tek başına ad değildir', async () => {
  await import('../english-words.js');
  const {creditFlags} = globalThis.MangaFlowTranslation;
  assert.deepEqual(creditFlags(['PR ALDERIN', 'OAKS', 'BRENNOR', 'RD', 'example.gg/discord', 'QC', 'KNEEL', 'RUN', 'Where are you going?']),
    [true, true, true, true, true, true, false, false, false]);
  assert.deepEqual(creditFlags(['PR ALDERIN', 'OAKS', 'JINWOO']), [true, false, false], 'tek görev satırı yetmez');
  assert.deepEqual(creditFlags(['JINWOO', 'Hello there.']), [false, false]);
});
