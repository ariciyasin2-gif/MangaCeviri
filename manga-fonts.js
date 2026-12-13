(() => {
  if (globalThis.MangaFlowFonts) return;
  const catalog = [
    {name: 'Bangers', file: 'Bangers-Regular.woff2', slanted: true},
    {name: 'Kalam', file: 'Kalam-Regular.woff2', slanted: true},
    {name: 'Comic Relief', file: 'ComicRelief-Regular.woff2'},
    {name: 'Patrick Hand', file: 'PatrickHand-Regular.woff2'},
    {name: 'Bungee', file: 'Bungee-Regular.woff2'}
  ].map(font => Object.freeze({...font, family: 'MangaFlow ' + font.name}));
  Object.freeze(catalog);
  const installed = new Set();
  const pending = new Map();
  // Tarayıcılar kurulu fontları listelemez; farklı örnek dizgilerde yerel fontun
  // ölçüsü fallback'ten ayrışıyorsa onu olası eşleştirme adayı olarak sun.
  const systemNames = ['Arial', 'Arial Black', 'Comic Sans MS', 'Georgia', 'Impact', 'Trebuchet MS', 'Verdana', 'Tahoma', 'Segoe UI', 'Segoe UI Variable', 'Calibri', 'Cambria', 'Candara', 'Century Gothic', 'Franklin Gothic Medium', 'Gill Sans', 'Palatino Linotype', 'Roboto', 'Noto Sans', 'DejaVu Sans', 'Liberation Sans'];
  let installedSystemFonts;
  function systemCandidates() {
    if (installedSystemFonts) return installedSystemFonts;
    let ctx;
    try { ctx = (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas')).getContext('2d'); } catch { return []; }
    if (!ctx) return [];
    const samples = ['Manga Flow 0123', 'iiii WWWW', 'Ğüşİöç 789'];
    const fallback = ['sans-serif', 'serif', 'monospace'].map(family => { ctx.font = `20px ${family}`; return samples.map(s => ctx.measureText(s).width); });
    return installedSystemFonts = systemNames.filter(name => {
      const escaped = '"' + name.replace(/["\\]/g, '\\$&') + '"';
      return fallback.some((base, index) => {
        ctx.font = `20px ${escaped},${['sans-serif', 'serif', 'monospace'][index]}`;
        return samples.some((s, i) => Math.abs(ctx.measureText(s).width - base[i]) > 0.2);
      });
    }).map(name => Object.freeze({name, family: name, system: true}));
  }

  const find = name => catalog.find(font => font.name === name);

  function ensure(font) {
    if (!globalThis.document?.fonts || typeof FontFace !== 'function') return Promise.resolve(false);
    if (installed.has(font.name)) return Promise.resolve(true);
    if (!pending.has(font.name)) {
      const load = (async () => {
        const reply = await chrome.runtime.sendMessage({type: 'mangaFont', name: font.name});
        if (!reply?.ok) return false;
        // Baytlar eklenti kökeninden gelir. Sayfa CSP'sine veya harici bir font isteğine gerek kalmaz.
        const bytes = Uint8Array.from(atob(reply.result), char => char.charCodeAt(0));
        const face = await new FontFace(font.family, bytes).load();
        document.fonts.add(face);
        installed.add(font.name);
        return true;
      })().catch(() => false).finally(() => pending.delete(font.name));
      pending.set(font.name, load);
    }
    return pending.get(font.name);
  }

  async function candidates() {
    await Promise.all(catalog.map(ensure));
    return catalog.filter(font => installed.has(font.name));
  }

  globalThis.MangaFlowFonts = Object.freeze({catalog, find, ensure, candidates, systemCandidates, isLoaded: font => installed.has(font.name)});
})();
