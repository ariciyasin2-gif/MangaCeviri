// Servis çalışanının mesaj kapısı: joker alan adları ve motor beklerken gelen iptaller. Tarayıcı, ağ ve motor sahtedir.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const source = read('service-worker.js').replace(/^import .*$/gm, '');
const tick = () => new Promise(r => setImmediate(r));

function load({settings = {}, hasDocument = true, bytes = new Uint8Array([1, 2, 3])} = {}) {
  const listeners = [], asked = [], fetched = [], sent = [], held = {};
  const event = {addListener() {}};
  const store = {'mangaflow.settings': settings};
  const hold = (name, value) => held[name] ? held[name].then(() => value) : Promise.resolve(value);
  class OllamaClient { async describe(_o, signal) { signal.throwIfAborted(); sent.push({op: 'describe'}); return {id: 'ollama'}; } }
  const context = {
    console, URL, AbortController, AbortSignal, DOMException, crypto, setTimeout, clearTimeout, setInterval, clearInterval, btoa, Response, indexedDB: {},
    OllamaClient, ClaudeClient: class {}, engineFor: () => ({}), claudeKeys: {get: async () => undefined}, CLAUDE_KEY_VERIFIED: 'v', CLAUDE_USAGE_KEY: 'u', addUsage() {}, emptyUsage() {},
    MangaFlowStore: {Cache: class {}, serveCache: async () => ({ok: true})}, MangaFlowFonts: {find: () => null},
    fetch: async (url, {signal}) => { signal.throwIfAborted(); fetched.push(url); return new Response(bytes, {headers: {'content-type': 'image/webp'}}); },
    chrome: {
      runtime: {id: 'ext', getURL: p => 'chrome-extension://ext/' + p, onMessage: {addListener: f => listeners.push(f)}, onInstalled: event, onStartup: event,
        getPlatformInfo: async () => ({}), sendMessage: async m => { if (m.op === 'state') return hold('state', {ok: true, result: 'hazır'}); sent.push(m); return {ok: true, result: 'bitti'}; }},
      storage: {local: {get: async key => hold('storage', {[key]: store[key]}), set: async rows => void Object.assign(store, rows)}, onChanged: event},
      permissions: {contains: async q => { asked.push(...q.origins); return true; }, onAdded: event, onRemoved: event},
      offscreen: {hasDocument: async () => hasDocument, createDocument: async () => {}}, scripting: {getRegisteredContentScripts: async () => []}, tabs: {}
    }
  };
  vm.createContext(context);
  vm.runInContext(read('translation-contract.js'), context);
  vm.runInContext(source + '\nglobalThis.test={sitePattern,base64};', context);
  const ask = (m, sender = {id: 'ext', tab: {id: 1}, url: 'https://reader.test/1'}) => new Promise(resolve => { for (const f of listeners) if (f(m, sender, resolve)) return; });
  return {ask, asked, fetched, sent, held, api: context.test};
}

test('Joker içeren görsel adresi izin sorgusuna ve izin isteyen hata metnine dönüşmez', async () => {
  const h = load();
  for (const url of ['https://*/a.png', 'https://%2a/a.png', 'https://*.com/a.png', 'http://*.cdn.test:8080/a.png']) {
    const r = await h.ask({type: 'imageData', url, requestId: 'r'});
    assert.equal(r.ok, false, url);
    assert.doesNotMatch(r.error, /erişim izni gerekli/, url);
    assert.doesNotMatch(r.error, /\*/, url);
  }
  assert.deepEqual(h.asked, []);
  assert.deepEqual(h.fetched, []);
  for (const url of ['https://img.cdn-1.test/a.webp', 'http://[::1]:8080/a.webp', 'https://ünlü.test/a.webp'])
    assert.equal((await h.ask({type: 'imageData', url, requestId: 'r'})).result, 'data:image/webp;base64,AQID', url);
  assert.deepEqual(h.asked, ['https://img.cdn-1.test/*', 'http://[::1]:8080/*', 'https://xn--nl-wkac.test/*']);
});

test('Okuma adresi joker alan adını kabul etmez', () => {
  const {sitePattern} = load().api;
  for (const origin of ['https://*', 'https://*.com', 'ftp://a.test', 'https://a.test/yol']) assert.equal(sitePattern(origin), null, origin);
  assert.equal(sitePattern('https://reader.test:8443'), 'https://reader.test/*');
});

test('Motor sayfası hazırlanırken gelen iptal kaybolmaz; bırakılan görsel motora gönderilmez', async () => {
  const h = load();
  let open;
  h.held.state = new Promise(r => open = r);
  const ocr = h.ask({type: 'engine', op: 'ocr', data: 'x', requestId: 'a'}), chromeJob = h.ask({type: 'chromeTranslator', op: 'translate', request: {}, requestId: 'b'});
  await tick();
  await h.ask({type: 'engine', op: 'cancel', requestId: 'a'});
  await h.ask({type: 'chromeTranslator', op: 'cancel', requestId: 'b'});
  open();
  for (const r of await Promise.all([ocr, chromeJob])) { assert.equal(r.ok, false); assert.match(r.error, /İptal/); }
  assert.deepEqual(h.sent.map(m => m.op), ['cancel', 'cancel']);
  assert.equal((await h.ask({type: 'engine', op: 'ocr', data: 'x', requestId: 'a'})).ok, true, 'aynı kimlikle yeni istek çalışır');
});

test('Ayar okunurken gelen iptal görsel indirmeyi ve Ollama isteğini başlatmaz', async () => {
  const h = load({settings: {translationMode: 'hybrid', ollamaEnabled: true}});
  let open;
  h.held.storage = new Promise(r => open = r);
  const image = h.ask({type: 'imageData', url: 'https://img.test/a.png', requestId: 'a'}), rpc = h.ask({type: 'hybridRpc', operation: 'describe', requestId: 'b'});
  await tick();
  await h.ask({type: 'cancelImage', requestId: 'a'});
  await h.ask({type: 'hybridCancel', requestId: 'b'});
  open();
  assert.equal((await image).ok, false);
  assert.equal((await rpc).ok, false);
  assert.deepEqual(h.fetched, []);
  assert.deepEqual(h.sent, []);
});

test('Yerleşik ve yedek base64 kodlayıcı aynı sonucu verir', () => {
  const {base64} = load().api, bytes = Uint8Array.from({length: 70001}, (_, i) => (i * 31) & 255);
  const plain = new Uint8Array(bytes);
  Object.defineProperty(plain, 'toBase64', {value: undefined});
  assert.equal(base64(plain), Buffer.from(bytes).toString('base64'));
  assert.equal(base64(bytes), Buffer.from(bytes).toString('base64'));
});
