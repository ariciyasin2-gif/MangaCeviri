import './english-words.js';
import { TranslatorRouter } from './translator-providers.js';
let sequence = 0, chain = Promise.resolve();
const pending = new Map();
let activeJob;
const rpc = (operation, payload) => new Promise((resolve, reject) => {
  if (cancelled.has(activeJob)) return reject(new DOMException('İptal edildi', 'AbortError'));
  const rpcId = ++sequence;
  pending.set(rpcId, {resolve, reject});
  postMessage({rpcId, job: activeJob, operation, payload});
});
const router = new TranslatorRouter(progress => postMessage({ progress }), rpc);
const cancelled = new Set(), live = new Set();
self.onmessage = ({ data: m }) => {
  if (m.rpcId) { const p = pending.get(m.rpcId); if (p) { pending.delete(m.rpcId); m.error ? p.reject(Error(m.error)) : p.resolve(m.result); } return; }
  // Kaydırılıp geçilen görselin işi: model yüklü kalır, kalan cümleler atlanır.
  if (m.op === 'cancel') { if (live.has(m.id)) cancelled.add(m.id); return; }
  live.add(m.id);
  chain = chain.catch(() => {}).then(async () => {
    try {
      if (cancelled.has(m.id)) return;
      activeJob = m.id;
      if (m.op === 'describe') { postMessage({ id: m.id, result: await router.describe(m.options) }); return; }
      // Ön yükleme: seçilen motoru ilk balon gelmeden hazırlar.
      if (m.op === 'warmup') { const d = await router.describe(m.options); if (d.engine.id === 'opus') await router.providers.opus.load(); postMessage({ id: m.id, result: d.engine.id }); return; }
      const signal = { get aborted() { return cancelled.has(m.id); } };
      postMessage({ id: m.id, result: await router.translate(m.request, m.options || {}, m.expected, signal) });
    } catch (e) { postMessage({ id: m.id, error: 'Çeviri: ' + (e.message || String(e)) }); }
    finally { activeJob = undefined; cancelled.delete(m.id); live.delete(m.id); }
  });
};
