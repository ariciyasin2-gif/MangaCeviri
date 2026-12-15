import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ctx = {console, crypto, TextEncoder, AbortController, DOMException, setTimeout, clearTimeout, performance};
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL('../content-store.js', import.meta.url), 'utf8'), ctx);
const {RemoteCache, serveCache, removeSiteCache} = ctx.MangaFlowStore;

class MemoryCache {
  constructor() { this.rows = new Map(); }
  async get(store, key, version) { const r = this.rows.get(store + key); return r?.version === version ? r.value : undefined; }
  async put(store, key, value, version) { this.rows.set(store + key, {value: structuredClone(value), version}); }
  async clear() { this.rows.clear(); }
}

test('içerik betiği önbelleği arka plandaki depoya mesajla okur ve yazar', async () => {
  const backing = new MemoryCache(), sent = [];
  const cache = new RemoteCache(async (m) => { sent.push(m); return JSON.parse(JSON.stringify(await serveCache(backing, JSON.parse(JSON.stringify(m))))); });
  assert.equal(await cache.get('tr', 'context:a', 'v1'), undefined);
  await cache.put('tr', 'context:a', {balloons: ['Merhaba']}, 'v1');
  assert.equal((await cache.get('tr', 'context:a', 'v1')).balloons[0], 'Merhaba');
  assert.equal(await cache.get('tr', 'context:a', 'v2'), undefined);
  await cache.clear();
  assert.equal(await cache.get('tr', 'context:a', 'v1'), undefined);
  assert.ok(sent.every((m) => m.type === 'translationCache'));
});

test('arka plan geçersiz önbellek isteklerini reddeder', async () => {
  const backing = new MemoryCache();
  await assert.rejects(serveCache(backing, {op: 'get', store: 'secrets', key: 'a', version: 'v'}), /bölüm/);
  await assert.rejects(serveCache(backing, {op: 'get', store: 'tr', key: 42, version: 'v'}), /anahtar/);
  await assert.rejects(serveCache(backing, {op: 'put', store: 'tr', key: 'a', version: 'v'}), /boş/);
  await assert.rejects(serveCache(backing, {op: 'put', store: 'ocr', key: 'a', version: 'v', value: 'x'.repeat(5 * 1024 * 1024)}), /büyük/);
  await assert.rejects(serveCache(backing, {op: 'drop', store: 'tr', key: 'a', version: 'v'}), /işlem/);
  assert.equal(backing.rows.size, 0);
});

test('önbelleğe ulaşılamazsa çeviri sürer, temizleme hatası gösterilir', async () => {
  const warned = [];
  const cache = new RemoteCache(async () => { throw Error('Extension context invalidated.'); }, (e) => warned.push(e.message));
  assert.equal(await cache.get('ocr', 'k', 'v'), undefined);
  await cache.put('ocr', 'k', [{text: 'A'}], 'v');
  await assert.rejects(cache.clear(), /invalidated/);
  assert.equal(warned.length, 2);
});

function fakeIdb(stores) {
  const dbs = new Map(Object.entries(stores)), deleted = [];
  const later = (r, fn) => { setTimeout(() => fn(r)); return r; };
  return {
    deleted,
    async databases() { return [...dbs.keys()].map((name) => ({name})); },
    open(name) {
      const names = dbs.get(name) || [];
      return later({}, (r) => { r.result = {objectStoreNames: {length: names.length, contains: (s) => names.includes(s)}, close() {}}; r.onsuccess(); });
    },
    deleteDatabase(name) { deleted.push(name); dbs.delete(name); return later({}, (r) => r.onsuccess()); }
  };
}

test('eski sürümün site kökenindeki önbelleği silinir, sitenin kendi veritabanına dokunulmaz', async () => {
  const ours = fakeIdb({mangaflow: ['ocr', 'tr']});
  assert.equal(await removeSiteCache(ours), true);
  assert.deepEqual([...ours.deleted], ['mangaflow']);
  const theirs = fakeIdb({mangaflow: ['chapters', 'users']});
  assert.equal(await removeSiteCache(theirs), false);
  assert.equal(theirs.deleted.length, 0);
  const none = fakeIdb({});
  assert.equal(await removeSiteCache(none), false);
});
