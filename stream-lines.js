// Akışlı HTTP yanıtını satır satır okur. Ollama (NDJSON) ve Claude (SSE) yanıtları parça parça geldiği için
// tarayıcı, yanıtı 30 saniye bekleyen servis çalışanını kapatmaz. Toplam boyut `limit` baytı aşınca okuma kesilir.
export async function readLines(response, onLine, limit, tooLarge) {
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = '', size = 0;
  const flush = all => {
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, i).replace(/\r$/, ''); buffer = buffer.slice(i + 1); onLine(line); }
    if (all && buffer) { const line = buffer.replace(/\r$/, ''); buffer = ''; onLine(line); }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) { buffer += decoder.decode(); flush(true); return; }
      size += value.byteLength;
      if (size > limit) throw Error(tooLarge);
      buffer += decoder.decode(value, { stream: true });
      flush(false);
    }
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
}
