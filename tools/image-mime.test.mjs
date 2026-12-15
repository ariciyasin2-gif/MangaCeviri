import test from 'node:test';
import assert from 'node:assert/strict';
import '../translation-contract.js';

const {imageMime} = globalThis.MangaFlowTranslation;

test('Görsel türü veri adresine temiz yazılır', () => {
  assert.equal(imageMime('image/jpeg'), 'image/jpeg');
  assert.equal(imageMime('Image/WEBP; charset=binary'), 'image/webp');
  assert.equal(imageMime(' image/svg+xml '), 'image/svg+xml');
});

test('Görsel olmayan veya bozuk tür image/png olur', () => {
  for (const t of [null, undefined, '', 'application/octet-stream', 'text/html', 'image/', 'image/png,evil', 'image/png;base64,AAAA', 'x'.repeat(300)])
    assert.equal(imageMime(t), 'image/png', String(t));
});
