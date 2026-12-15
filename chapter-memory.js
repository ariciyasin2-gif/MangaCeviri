(function (root) {
  "use strict";
  const C = root.MangaFlowTranslation;

  // Kaydırma konumu ve takip parametreleri okuma kimliğine girmez.
  function scope(address) {
    const url = new URL(address);
    const route = /^#!?\//.test(url.hash) ? new URL(url.hash.replace(/^#!?/, ""), url.origin) : url;
    const path = route.pathname.replace(/\/+$/, "").replace(/\/page[-/]\d+$/i, "");
    const chapter = path.match(/^(.*?)\/(?:chapters?|ch|bolum|bölüm|b%C3%B6l%C3%BCm)[-_/]?(\d[^/]*)/i);
    const series = path.match(/^(.*?\/(?:comics?|manga|manhwa|series|webtoon|title|read)\/[^/]+)/i);
    const param = (...names) => names.map(name => route.searchParams.get(name)).find(Boolean);
    const seriesId = param("series_id","manga_id","comic_id","series","manga","comic","title_no");
    const chapterId = param("chapter","chapter_id","ch","episode_no","episode","bolum");
    const id = param("id");
    const base = chapter?.[1] || series?.[1] || path;
    const slug = seriesId || (id && chapterId ? id : "");
    const known = slug || chapter?.[1] || series?.[1] || (chapterId && path.split("/").length > 2);
    const generic = /^\/(?:comics?|manga|manhwa|series|webtoon|title|read|reader)$/i.test(base);
    const key = known && (slug || !generic) ? JSON.stringify([url.origin, base, slug]) : "";
    const chapterPath = chapter ? chapter[0] : path;
    return {
      series: key ? "mangaflow.series." + key : "",
      label: key ? (slug || base.split("/").at(-1)) : "",
      chapter: JSON.stringify([url.origin, chapterPath, seriesId, chapterId, id, url.hash.match(/^#(?:ch(?:apter)?|episode)[-/=]?\d+/i)?.[0]])
    };
  }

  function merge(globalTerms, seriesTerms) {
    const result = Object.create(null), seen = new Set();
    for (const dict of [seriesTerms, globalTerms]) {
      for (const [name, value] of Object.entries(C.glossary(dict))) {
        const key = name.toLowerCase();
        if (!seen.has(key)) result[name] = value;
        seen.add(key);
      }
    }
    return C.glossary(result);
  }

  // Görsellerin mevcut sonuçlarını kullan. Piksel, sekme geçmişi veya ayrı bir bölüm arşivi tutma.
  class ChapterMemory {
    constructor() { this.clear(); }
    clear() {
      this.epoch = {};
      this.pages = new WeakMap();
      this.pending = new WeakMap();
      this.last = null;
    }
    begin(img) {
      const epoch = this.epoch;
      let finish;
      const promise = new Promise(resolve => { finish = resolve; });
      this.pending.set(img, promise);
      return {
        epoch,
        finish: () => {
          if (this.pending.get(img) === promise) this.pending.delete(img);
          finish();
        }
      };
    }
    remove(img) {
      this.pages.delete(img);
      if (img === this.last) this.last = null;
    }
    record(img, rows, epoch) {
      if (epoch !== this.epoch) return;
      this.pages.set(img, rows);
      if (rows.length) this.last = img;
    }
    collect(ordered, img, depth, include = false, exclude = []) {
      const index = ordered.indexOf(img);
      if (index < 0) return [];
      const seen = new Set(exclude), pairs = [];
      for (let i = include ? index : index - 1; i >= 0 && pairs.length < depth; i--) {
        const rows = this.pages.get(ordered[i]);
        if (!rows) break; // Hızlı kaydırmada aradaki okunmamış sayfaları atlama.
        for (let j = rows.length - 1; j >= 0 && pairs.length < depth; j--) {
          const b = rows[j];
          if (seen.has(b.id)) continue;
          seen.add(b.id);
          // Elle düzeltilen metin kullanıcıya aittir; Claude'a veya hibrit bağlama gönderilmez.
          if (b.text && b.tr && !b.issue && !b.edited && ['claude','hybrid'].includes(b.engine)) pairs.unshift({ en: b.text, tr: b.tr });
        }
      }
      return C.dialogue(pairs, depth);
    }
    async before(order, img, depth, exclude, signal, epoch) {
      if (epoch !== this.epoch || signal.aborted) return [];
      const list = order(), pos = list.indexOf(img);
      const pending = pos > 0 && this.pending.get(list[pos - 1]);
      // Yalnızca zaten çalışan önceki işi bekle. OCR ve diğer sekmeler devam eder.
      if (pending) {
        let timer, stop;
        try {
          await Promise.race([pending, new Promise(resolve => {
            stop = resolve;
            timer = setTimeout(resolve, 2500);
            signal.addEventListener("abort", stop, { once: true });
          })]);
        } finally {
          clearTimeout(timer);
          signal.removeEventListener("abort", stop);
        }
      }
      return epoch === this.epoch && !signal.aborted ? this.collect(order(), img, depth, false, exclude) : [];
    }
  }
  // Adres bölüm değiştirdiğinde, değişiklikten önce eklenmiş görsellerden hangisinin yeni bölüme ait olduğunu söyler.
  // Sonsuz kaydırmalı okuyucular sonraki bölümü önceden ekler, bazı okuyucular da önce içeriği sonra adresi günceller.
  // Henüz çevrilmemiş, gizli olmayan ve görünür alanda ya da altında duran görsel yeni bölümdendir; yukarıda kalan
  // veya gizlenmiş önceki bölüm görselleri eski bölümde kalır.
  function joinsNewChapter(rect, done) {
    return !done && !!rect && rect.height > 0 && rect.width > 0 && rect.bottom > 0;
  }
  root.MangaFlowMemory = { scope, merge, ChapterMemory, joinsNewChapter };
})(globalThis);
