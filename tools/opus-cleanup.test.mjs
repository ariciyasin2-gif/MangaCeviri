import test from 'node:test';
import assert from 'node:assert/strict';
import '../translation-contract.js';

const {trimRepeats} = globalThis.MangaFlowTranslation;

test('OPUS tekrarları ve kaynakta olmayan kısa replikler atılır (gerçek çıktılar)', () => {
  const cases = [
    ['Outer gods.', 'Dış tanrılar. Dış tanrılar. Dış tanrılar.', 'Dış tanrılar.'],
    ['That was.', 'Öyleydi. Öyleydi.', 'Öyleydi.'],
    ['Were known as supreme beings.', 'Yüce varlıklar olarak bilinirlerdi. Onlar yüce varlıklar olarak bilinirlerdi.', 'Yüce varlıklar olarak bilinirlerdi.'],
    ['In that process, numerous substances, souls and laws were birthed.', 'Bu süreçte çok sayıda madde, ruh ve yasa doğdu. Bu süreçte çok sayıda madde, ruh ve yasa doğdu.', 'Bu süreçte çok sayıda madde, ruh ve yasa doğdu.'],
    ['The absolute entities that had created numerous universes since ancient times', 'Antik çağlardan beri sayısız evren yaratan mutlak varlıklar - - Eski çağlardan beri sayısız evrenler yaratan mutlak varlıklar.', 'Antik çağlardan beri sayısız evren yaratan mutlak varlıklar'],
    ['To watch their creations go to war with each other.', 'Yarattıklarının birbirleriyle savaşmasını izlemek için. Onların yaratılışlarının birbirleriyle savaşa girmesini izlemek için.', 'Yarattıklarının birbirleriyle savaşmasını izlemek için.'],
    ['Thought of a way to entertain themselves.', 'Kendini eğlendirmenin bir yolunu düşündüm. - Evet.', 'Kendini eğlendirmenin bir yolunu düşündüm.'],
    ['While all that was taking place, something happened.', 'Bütün bunlar olurken bir şey oldu. - Ne?', 'Bütün bunlar olurken bir şey oldu.'],
  ];
  for (const [source, output, expected] of cases) assert.equal(trimRepeats(source, output), expected, source);
});

test('Doğru çeviriler değişmez', () => {
  const same = [
    ['Are you okay?', 'İyi misin?'],
    ['No, no, no!', 'Hayır, hayır, hayır!'],
    ['I told you. He left.', 'Sana söyledim. O gitti.'],
    ['Wait - who are you?', 'Bekle - sen kimsin?'],
    ['Although that meant that numerous creations had to fight in endless wars, die and be reborn repeatedly,', 'Bu, sayısız yaratımın sonsuz savaşlarda savaşmak, ölmek ve tekrar tekrar yeniden doğmak zorunda olduğu anlamına gelse de,'],
    ['Hello, my friend!', 'Merhaba dostum!'],
  ];
  for (const [source, output] of same) assert.equal(trimRepeats(source, output), output, source);
  assert.equal(trimRepeats('x', null), null);
});
