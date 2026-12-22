(function (root) {
  "use strict";
  class PermanentError extends Error {
    constructor(message) {
      super(message);
      this.name = "PermanentError";
    }
  }
  class TaskQueue {
    constructor(concurrency = 1, onError = () => {
    }) {
      this.concurrency = concurrency;
      this.onError = onError;
    }
    tasks = /* @__PURE__ */ new Map();
    running = 0;
    seq = 0;
    get pendingCount() {
      let n = 0;
      for (const t of this.tasks.values()) if (!t.started) n++;
      return n;
    }
    get runningCount() {
      return this.running;
    }
    has(key) {
      return this.tasks.has(key);
    }
    setConcurrency(n) {
      this.concurrency = Math.max(1, Math.floor(n));
      this.pump();
    }
    /** Aynı anahtar zaten kuyrukta/çalışıyorsa yeni görev oluşturmaz; yalnızca önceliği yükseltir. */
    enqueue(key, priority, fn) {
      const existing = this.tasks.get(key);
      if (!existing && this.tasks.size >= 8) return Promise.resolve("full");
      if (existing) {
        if (!existing.started && priority < existing.priority) existing.priority = priority;
        return existing.promise;
      }
      let resolve;
      const promise = new Promise((r) => resolve = r);
      const task = {
        key,
        priority,
        seq: this.seq++,
        fn,
        controller: new AbortController(),
        started: false,
        promise,
        resolve
      };
      this.tasks.set(key, task);
      this.pump();
      return promise;
    }
    reprioritize(key, priority) {
      const t = this.tasks.get(key);
      if (t && !t.started) t.priority = priority;
    }
    /** Bekleyen görevi kaldırır; çalışan görevin sinyalini iptal eder. */
    cancel(key) {
      const t = this.tasks.get(key);
      if (!t) return false;
      t.controller.abort();
      if (!t.started) {
        this.tasks.delete(key);
        t.resolve("cancelled");
      }
      return true;
    }
    /** Yalnızca henüz başlamamış görevleri iptal eder (çalışanlara dokunmaz) veya hepsini. `keep` içindeki anahtarlar sürer. */
    cancelAll(opts = {}) {
      for (const t of [...this.tasks.values()]) {
        if ((!t.started || opts.includeRunning) && !opts.keep?.has(t.key)) this.cancel(t.key);
      }
    }
    pump() {
      while (this.running < this.concurrency) {
        let best;
        for (const t of this.tasks.values()) {
          if (t.started) continue;
          if (!best || t.priority < best.priority || t.priority === best.priority && t.seq < best.seq) best = t;
        }
        if (!best) return;
        this.start(best);
      }
    }
    start(t) {
      t.started = true;
      this.running++;
      let result = "done";
      Promise.resolve().then(() => t.fn(t.controller.signal)).catch((err) => {
        if (t.controller.signal.aborted) result = "cancelled";
        else {
          result = "error";
          try {
            this.onError(t.key, err);
          } catch {
          }
        }
      }).finally(() => {
        if (t.controller.signal.aborted && result === "done") result = "cancelled";
        this.running--;
        if (this.tasks.get(t.key) === t) this.tasks.delete(t.key);
        t.resolve(result);
        this.pump();
      });
    }
  }
  const DEFAULT_LIMITS = {
    ocr: { maxEntries: 3e3, maxBytes: 30 * 1024 * 1024 },
    tr: { maxEntries: 2e4, maxBytes: 20 * 1024 * 1024 }
  };
  function req(r) {
    return new Promise((res, rej) => {
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  function done(tx) {
    return new Promise((res, rej) => {
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error ?? new Error("IndexedDB işlemi iptal edildi"));
    });
  }
  class Cache {
    constructor(name = "mangaflow", idb = indexedDB, limits = DEFAULT_LIMITS) {
      this.name = name;
      this.idb = idb;
      this.limits = limits;
    }
    dbp;
    // Eski çevirileri kaybetmeden düz metin anahtarlarını küçük gruplarla taşı.
    async migrateKeys(db) {
      const prefix = '{"engine":';
      const range = globalThis.IDBKeyRange?.bound(prefix, prefix + '\uffff');
      for (;;) {
        const source = db.transaction('tr').objectStore('tr');
        const keys = await req(source.getAllKeys(range, range ? 16 : undefined));
        const old = keys.filter(k => typeof k === 'string' && k.startsWith(prefix)).slice(0,16);
        if (!old.length) return;
        const hashed = await Promise.all(old.map(key => globalThis.MangaFlowTranslation.hashIdentity(key)));
        const tx = db.transaction('tr','readwrite'), s = tx.objectStore('tr');
        const totals = await this.totals(s);
        for (const [i,key] of old.entries()) {
          const rec = await req(s.get(key));
          if (!rec) continue;
          const next = hashed[i], existing = await req(s.get(next));
          s.delete(key);
          totals.bytes -= rec.size;
          if (existing) { totals.entries--; continue; }
          rec.size += next.length - key.length;
          rec.key = next;
          totals.bytes += rec.size;
          s.put(rec);
        }
        s.put(totals);
        await done(tx);
      }
    }
    db() {
      if (!this.dbp) {
        this.dbp = new Promise((res, rej) => {
          const open = this.idb.open(this.name, 1);
          open.onupgradeneeded = () => {
            const db = open.result;
            for (const s of ["ocr", "tr"]) {
              const store = db.createObjectStore(s, { keyPath: "key" });
              store.createIndex("lastUsed", "lastUsed");
            }
          };
          open.onsuccess = () => {
            const db = open.result;
            this.migrateKeys(db).then(() => res(db), error => { db.close(); rej(error); });
          };
          open.onerror = () => rej(open.error);
        });
        this.dbp.catch(() => this.dbp = void 0);
      }
      return this.dbp;
    }
    // Aynı işlemde güncellenen toplam, sayfalar arasında da geçerlidir.
    // Eski kayıtlar için yalnızca ilk yazmada imleçle tek geçiş yapılır.
    async totals(s, save = true) {
      const old = await req(s.get(['usage']));
      if (old) return old;
      const totals = {key: ['usage'], entries: 0, bytes: 0};
      await new Promise((resolve, reject) => {
        const cursor = s.index('lastUsed').openCursor();
        cursor.onerror = () => reject(cursor.error);
        cursor.onsuccess = () => {
          const row = cursor.result;
          if (!row) return resolve();
          totals.bytes += row.value.size;
          totals.entries++;
          row.continue();
        };
      });
      // Üstveride lastUsed yoktur, LRU dizinine girmez.
      if (save) s.put(totals);
      return totals;
    }
    async get(store, key, version) {
      const db = await this.db();
      const tx = db.transaction(store, "readwrite");
      const s = tx.objectStore(store);
      const rec = await req(s.get(key));
      if (!rec) return void 0;
      // Yazı tipi eşleştirilmiş OCR kaydı, sabit yazı tipi ("-fixed") isteğine de yeter; silinip yeniden okunmaz.
      if (rec.version !== version && rec.version + '-fixed' !== version) {
        const totals = await this.totals(s);
        totals.entries--;
        totals.bytes -= rec.size;
        s.put(totals);
        s.delete(key);
        await done(tx);
        return void 0;
      }
      const now = Date.now();
      if (now - rec.lastUsed >= 60000 || now < rec.lastUsed) {
        rec.lastUsed = now;
        s.put(rec);
      }
      await done(tx);
      return rec.value;
    }
    async put(store, key, value, version) {
      const db = await this.db();
      const tx = db.transaction(store, "readwrite");
      const rec = { key, value, version, size: JSON.stringify(value).length + key.length, lastUsed: Date.now() };
      const s = tx.objectStore(store);
      const [old, totals] = await Promise.all([req(s.get(key)), this.totals(s)]);
      totals.bytes += rec.size - (old?.size || 0);
      if (!old) totals.entries++;
      s.put(rec);
      s.put(totals);
      await done(tx);
      const limit = this.limits[store];
      if (totals.entries > limit.maxEntries || totals.bytes > limit.maxBytes) {
        await this.prune(store);
      }
    }
    /** En az kullanılan kayıtları, limitler içine girene kadar siler. */
    async prune(store, limits = this.limits[store]) {
      const db = await this.db();
      const tx = db.transaction(store, "readwrite");
      const s = tx.objectStore(store);
      const totals = await this.totals(s);
      let removed = 0;
      const over = () => totals.entries > limits.maxEntries || totals.bytes > limits.maxBytes;
      if (over()) await new Promise((resolve, reject) => {
        const cursor = s.index('lastUsed').openCursor();
        cursor.onerror = () => reject(cursor.error);
        cursor.onsuccess = () => {
          const row = cursor.result;
          if (!row || !over()) return resolve();
          totals.bytes -= row.value.size;
          totals.entries--;
          row.delete();
          removed++;
          row.continue();
        };
      });
      if (removed) s.put(totals);
      await done(tx);
      return removed;
    }
    async clear() {
      const db = await this.db();
      const tx = db.transaction(["ocr", "tr"], "readwrite");
      tx.objectStore("ocr").clear();
      tx.objectStore("tr").clear();
      await done(tx);
    }
    async stats() {
      const db = await this.db();
      const tx = db.transaction(["ocr", "tr"], "readonly");
      const out = {};
      for (const s of ["ocr", "tr"]) {
        const {entries, bytes} = await this.totals(tx.objectStore(s), false);
        out[s] = {entries, bytes};
      }
      return out;
    }
    async close() {
      if (!this.dbp) return;
      (await this.dbp).close();
      this.dbp = void 0;
    }
  }

  // Sayfa betikleri sitenin IndexedDB alanını okuyup değiştirebilir. Bu yüzden içerik betiği önbelleği
  // kendisi tutmaz; kayıtlar eklentinin kendi kökeninde, arka plandaki Cache içinde durur.
  const CACHE_STORES = ["ocr", "tr"], CACHE_VALUE_LIMIT = 4 * 1024 * 1024;
  function cacheRequest(m) {
    if (!CACHE_STORES.includes(m?.op === "clear" ? "ocr" : m?.store)) throw Error("Geçersiz önbellek bölümü.");
    if (m.op === "clear") return {op: "clear"};
    if (typeof m.key !== "string" || !m.key || m.key.length > 512) throw Error("Geçersiz önbellek anahtarı.");
    if (typeof m.version !== "string" || m.version.length > 256) throw Error("Geçersiz önbellek sürümü.");
    if (m.op === "get") return {op: "get", store: m.store, key: m.key, version: m.version};
    if (m.op !== "put") throw Error("Geçersiz önbellek işlemi.");
    const size = JSON.stringify(m.value ?? null).length;
    if (m.value === void 0 || size > CACHE_VALUE_LIMIT) throw Error("Önbellek kaydı çok büyük veya boş.");
    return {op: "put", store: m.store, key: m.key, value: m.value, version: m.version};
  }
  async function serveCache(cache, m) {
    const r = cacheRequest(m);
    if (r.op === "get") return {ok: true, value: await cache.get(r.store, r.key, r.version) ?? null};
    if (r.op === "put") await cache.put(r.store, r.key, r.value, r.version);
    else await cache.clear();
    return {ok: true};
  }
  class RemoteCache {
    constructor(send = (m) => chrome.runtime.sendMessage(m), warn = (e) => console.warn("MangaÇeviri önbelleği:", e?.message || e)) {
      this.send = send;
      this.warn = warn;
    }
    async call(m) {
      const r = await this.send({type: "translationCache", ...m});
      if (!r?.ok) throw Error(r?.error || "Önbellek yanıt vermedi.");
      return r;
    }
    // Hatayı "kayıt yok"tan ayırır: ücretli çeviride kayıtlı sonuç görülemeden istek gönderilmez.
    async read(store, key, version) { return (await this.call({op: "get", store, key, version})).value ?? void 0; }
    // Önbellek erişilemezse çeviri durmaz: okuma boş döner, yazma atlanır. Temizleme hatası kullanıcıya gösterilir.
    async get(store, key, version) {
      try { return await this.read(store, key, version); }
      catch (e) { this.warn(e); return void 0; }
    }
    async put(store, key, value, version) {
      try { await this.call({op: "put", store, key, value, version}); }
      catch (e) { this.warn(e); }
    }
    async clear() { await this.call({op: "clear"}); }
  }
  /** Eski sürümlerin sitenin kendi kökeninde bıraktığı önbelleği siler; yalnızca bizim biçimimizdeki veritabanına dokunur. */
  async function removeSiteCache(idb = globalThis.indexedDB, name = "mangaflow") {
    if (!idb?.databases) return false;
    const list = await idb.databases();
    if (!list.some((d) => d.name === name)) return false;
    const db = await new Promise((resolve, reject) => {
      const open = idb.open(name);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
      open.onblocked = () => reject(Error("blocked"));
    });
    const ours = CACHE_STORES.every((s) => db.objectStoreNames.contains(s)) && db.objectStoreNames.length === CACHE_STORES.length;
    db.close();
    if (!ours) return false;
    await new Promise((resolve, reject) => {
      const del = idb.deleteDatabase(name);
      del.onsuccess = resolve;
      del.onerror = () => reject(del.error);
      del.onblocked = resolve;
    });
    return true;
  }

  // Düzeltmeler sayfanın IndexedDB alanına veya model istemlerine eklenmez.
  class Corrections {
    constructor(storage, prefix) {
      this.storage = storage;
      this.prefix = 'mangaflow.edits.' + prefix + '.';
      this.chain = Promise.resolve();
    }
    // Balon kimliğinin sonundaki sıra numarası okuma yönüyle değişebilir. Kayıt bu yüzden görselin kimliği ile balonun
    // yerine bağlanır. Sıra numaralı kayıt da konumla birlikte tutulur: OCR güncellenip kutular biraz kayınca düzeltme
    // onunla bulunur. Eski sürümün konumsuz kayıtları olduğu gibi okunur.
    place(bubble) {
      const {x, y, w, h} = bubble.box || {}, at = [x, y, w, h];
      return at.every(Number.isFinite) ? at.map(v => Math.round(v * 1000)) : null;
    }
    key(bubble) {
      const at = this.place(bubble);
      return at ? this.prefix + bubble.id.replace(/-\d+$/, '') + '@' + at.join() : this.orderKey(bubble);
    }
    orderKey(bubble) { return this.prefix + bubble.id; }
    near(row, bubble) {
      const at = this.place(bubble);
      return !row?.at || !at || row.at.every((v, i) => Math.abs(v - at[i]) <= 30);
    }
    write(bubble, value) {
      const row = {text: bubble.text, value}, at = this.place(bubble);
      const record = {[this.key(bubble)]: row, [this.orderKey(bubble)]: at ? {...row, at} : row};
      this.chain = this.chain.catch(() => {}).then(() => this.storage.set(record));
      return this.chain;
    }
    async load(bubbles) {
      if (!bubbles.length) return new Map();
      await this.chain.catch(() => {});
      const saved = await this.storage.get(bubbles.flatMap(b => [this.key(b), this.orderKey(b)]));
      const found = new Map();
      for (const bubble of bubbles) {
        const ordered = saved[this.orderKey(bubble)];
        const row = [saved[this.key(bubble)], this.near(ordered, bubble) ? ordered : undefined].find(row => row?.text === bubble.text && typeof row.value === 'string' && row.value.trim());
        if (row) found.set(bubble.id, row.value);
      }
      return found;
    }
    clear() {
      this.chain = this.chain.catch(() => {}).then(async () => {
        const keys = this.storage.getKeys ? await this.storage.getKeys() : Object.keys(await this.storage.get(null));
        const mine = keys.filter(k => k.startsWith(this.prefix));
        if (mine.length) await this.storage.remove(mine);
      });
      return this.chain;
    }
  }
  root.MangaFlowStore = {Cache, RemoteCache, serveCache, removeSiteCache, TaskQueue, PermanentError, Corrections};
})(globalThis);
