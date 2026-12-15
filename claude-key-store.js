// Claude API anahtarının deposu. Açılır pencere ve servis çalışanı ortak kullanır; içe aktarımı yoktur.
// chrome.storage.local okuma sitelerinde çalışan içerik betiklerine de açıktır ve değişiklik olayları anahtarı o sekmelere taşır.
// Bu yüzden anahtar eklentinin kendi kökenindeki IndexedDB'de tutulur: oraya yalnızca eklenti sayfaları ve servis çalışanı erişir.
// chrome.storage.local'da yalnızca gizli olmayan "doğrulandı" zaman damgası kalır; içerik betikleri kayıt ve silmeyi ondan öğrenir.
export const LEGACY_CLAUDE_KEY = 'mangaflow.claudeKey';
export const CLAUDE_KEY_VERIFIED = 'mangaflow.claudeKeyVerified';
const DB = 'mangaceviri-secrets', STORE = 'kv', ID = 'claudeKey';

const valid = key => typeof key === 'string' && key.length > 0;

export class ClaudeKeyStore {
  constructor({idb = globalThis.indexedDB, storage = globalThis.chrome?.storage?.local} = {}) {
    this.idb = idb;
    this.storage = storage;
  }

  open() {
    return new Promise((resolve, reject) => {
      const request = this.idb.open(DB, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || Error('Anahtar deposu açılamadı.'));
      request.onblocked = () => reject(Error('Anahtar deposu başka bir pencerede kilitli.'));
    });
  }

  async run(mode, action) {
    const db = await this.open();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, mode), request = action(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(request?.result);
        tx.onerror = tx.onabort = () => reject(tx.error || Error('Anahtar deposuna yazılamadı.'));
      });
    } finally { db.close(); }
  }

  /**
   * Kayıtlı anahtarı döndürür. Eski sürümün chrome.storage.local'a yazdığı anahtarı buraya taşır ve oradan siler.
   * Taşınan anahtar her okumada silindiği için orada bulunan bir anahtar, depodakinden her zaman daha yenidir.
   */
  async get() {
    const legacy = (await this.storage.get(LEGACY_CLAUDE_KEY))[LEGACY_CLAUDE_KEY];
    if (legacy !== undefined) {
      if (valid(legacy)) await this.run('readwrite', store => store.put(legacy, ID));
      await this.storage.remove(LEGACY_CLAUDE_KEY);
    }
    const key = await this.run('readonly', store => store.get(ID));
    return valid(key) ? key : undefined;
  }

  /** Anahtarı kaydeder ve içerik betiklerine yalnızca yeni zaman damgasını duyurur. */
  async set(key) {
    if (!valid(key)) throw Error('Geçersiz Claude API anahtarı.');
    await this.run('readwrite', store => store.put(key, ID));
    await this.storage.remove(LEGACY_CLAUDE_KEY);
  }

  async remove() {
    await this.run('readwrite', store => store.delete(ID));
    await this.storage.remove([LEGACY_CLAUDE_KEY, CLAUDE_KEY_VERIFIED]);
  }
}

export const claudeKeys = new ClaudeKeyStore();
