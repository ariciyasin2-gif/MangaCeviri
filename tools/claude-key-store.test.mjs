// Claude anahtarının içerik betiklerine açık chrome.storage.local'da durmadığını sınar. Gerçek anahtar kullanılmaz.
import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {ClaudeKeyStore,LEGACY_CLAUDE_KEY,CLAUDE_KEY_VERIFIED} from '../claude-key-store.js';

const KEY = ['sk', 'ant', 'a'.repeat(24)].join('-');
const NEWER = ['sk', 'ant', 'b'.repeat(24)].join('-');

// chrome.storage.local gibi davranır ve içerik betiklerine gidecek değişiklik olaylarını kaydeder.
function fakeStorage(initial = {}) {
  const data = {...initial}, events = [];
  const keys = k => typeof k === 'string' ? [k] : Array.isArray(k) ? k : Object.keys(k);
  return {data, events,
    async get(k) { const out = {}; for (const key of keys(k)) if (Object.hasOwn(data, key)) out[key] = data[key]; return out; },
    async set(obj) { for (const [k, v] of Object.entries(obj)) { events.push({k, oldValue: data[k], newValue: v}); data[k] = v; } },
    async remove(k) { for (const key of keys(k)) if (Object.hasOwn(data, key)) { events.push({k: key, oldValue: data[key]}); delete data[key]; } }
  };
}
const store = storage => new ClaudeKeyStore({idb: new IDBFactory(), storage});

test('Eski sürümün chrome.storage.local anahtarı bir kez taşınır ve oradan silinir', async () => {
  const storage = fakeStorage({[LEGACY_CLAUDE_KEY]: KEY, 'mangaflow.settings': {translationMode: 'claude'}});
  const keys = store(storage);
  assert.equal(await keys.get(), KEY);
  assert.equal(Object.hasOwn(storage.data, LEGACY_CLAUDE_KEY), false);
  assert.deepEqual(storage.data['mangaflow.settings'], {translationMode: 'claude'});
  assert.equal(await keys.get(), KEY);
});

test('Taşımadan sonra eski yere yazılan anahtar depodakinden yeni sayılır', async () => {
  const storage = fakeStorage();
  const keys = store(storage);
  await keys.set(KEY);
  await storage.set({[LEGACY_CLAUDE_KEY]: NEWER});
  assert.equal(await keys.get(), NEWER);
  assert.equal(Object.hasOwn(storage.data, LEGACY_CLAUDE_KEY), false);
});

test('Kaydetme anahtarı chrome.storage.local\'a ve değişiklik olaylarına koymaz', async () => {
  const storage = fakeStorage();
  const keys = store(storage);
  await keys.set(KEY);
  assert.equal(await keys.get(), KEY);
  assert.ok(!JSON.stringify(storage.data).includes(KEY));
  assert.ok(!storage.events.some(e => e.newValue === KEY));
});

test('Silme anahtarı ve doğrulama damgasını kaldırır; boş anahtar kaydedilmez', async () => {
  const storage = fakeStorage({[CLAUDE_KEY_VERIFIED]: 1});
  const keys = store(storage);
  await keys.set(KEY);
  await keys.remove();
  assert.equal(await keys.get(), undefined);
  assert.equal(Object.hasOwn(storage.data, CLAUDE_KEY_VERIFIED), false);
  await assert.rejects(() => keys.set(''), /Geçersiz/);
  assert.equal(await keys.get(), undefined);
});
