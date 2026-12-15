// Claude API kullanım sayacı: token sayıları ve liste fiyatıyla yaklaşık maliyet. İçe aktarımı yoktur; açılır pencere ve servis çalışanı ortak kullanır.
export const CLAUDE_USAGE_KEY = 'mangaflow.claudeUsage';
// Anthropic liste fiyatı, ABD doları / milyon token: [giriş, çıkış]. Haiku 5.5 fiyatı 100 bin tokenın altındaki isteklere aittir; eklentinin istekleri bu sınırın çok altında kalır.
export const CLAUDE_PRICES = Object.freeze({
  'claude-haiku-5-5': Object.freeze([0.10, 0.50]),
  'claude-sonnet-5-5': Object.freeze([2, 10]),
  'claude-opus-5-5': Object.freeze([4, 20])
});
const count = value => Number.isFinite(value) && value > 0 ? Math.round(value) : 0;

/** Bir yanıtın kullanımını dolar olarak döndürür; fiyatı bilinmeyen modelde null. Önbelleğe yazma 1,25, önbellekten okuma 0,1 giriş fiyatıyla sayılır. */
export function usageCost(model, usage) {
  const price = CLAUDE_PRICES[model];
  if (!price || !usage) return null;
  const input = count(usage.input_tokens) + 1.25 * count(usage.cache_creation_input_tokens) + 0.1 * count(usage.cache_read_input_tokens);
  return (input * price[0] + count(usage.output_tokens) * price[1]) / 1e6;
}

export function emptyUsage(now = Date.now()) {
  return { since: now, requests: 0, inputTokens: 0, outputTokens: 0, cost: 0, unpriced: 0 };
}

/** Eski toplamı değiştirmeden yeni toplam döndürür. Bozuk veya eksik kayıt sıfırdan başlar. */
export function addUsage(total, model, usage, now = Date.now()) {
  const base = total && typeof total === 'object' && Number.isFinite(total.since) ? total : emptyUsage(now);
  const cost = usageCost(model, usage);
  return {
    since: base.since,
    requests: count(base.requests) + 1,
    inputTokens: count(base.inputTokens) + count(usage?.input_tokens) + count(usage?.cache_creation_input_tokens) + count(usage?.cache_read_input_tokens),
    outputTokens: count(base.outputTokens) + count(usage?.output_tokens),
    cost: (Number.isFinite(base.cost) && base.cost > 0 ? base.cost : 0) + (cost ?? 0),
    unpriced: count(base.unpriced) + (cost === null ? 1 : 0)
  };
}

/** Açılır penceredeki tek satırlık özet. */
export function usageSummary(total) {
  if (!total || !count(total.requests)) return 'Henüz ücretli Claude isteği yok.';
  const n = new Intl.NumberFormat('tr-TR');
  // Bozuk kayıtta (eski sürüm, elle düzenleme) tutar yoksa açılır pencere hata vermesin.
  const value = Number.isFinite(total.cost) && total.cost > 0 ? total.cost : 0;
  const cost = value < 0.01 ? value.toLocaleString('tr-TR', { maximumSignificantDigits: 2 }) : value.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const since = new Date(total.since).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long' });
  return since + ' tarihinden beri ' + n.format(count(total.requests)) + ' istek, ' + n.format(count(total.inputTokens)) + ' giriş ve ' + n.format(count(total.outputTokens)) + ' çıkış tokenı. Yaklaşık ' + cost + ' $' + (total.unpriced ? ' (' + n.format(total.unpriced) + ' istek fiyatsız modelde)' : '') + '.';
}
