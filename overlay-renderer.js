(function(){
  function countLines(text, maxChars) {
    if (maxChars < 1) return Infinity;
    let lines = 1;
    let cur = 0;
    for (const word of text.split(/\s+/).filter(Boolean)) {
      const len = word.length;
      if (len > maxChars) {
        if (cur > 0) lines++;
        lines += Math.ceil(len / maxChars) - 1;
        cur = len % maxChars || maxChars;
        continue;
      }
      if (cur === 0) cur = len;
      else if (cur + 1 + len <= maxChars) cur += 1 + len;
      else {
        lines++;
        cur = len;
      }
    }
    return lines;
  }
  // Metin gerçek yazı tipiyle ölçülür (karakter sayısı tahmini kalın harflerde taşıyor, "efendim..!" gibi kelimeler bölünüyordu).
  let measureCtx;
  function measurer(size, { weight, italic }, fontFamily) {
    measureCtx ??= (typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(1, 1) : document.createElement("canvas")).getContext("2d");
    if (!measureCtx) return null;
    measureCtx.font = `${italic ? 'italic' : 'normal'} ${weight} ${size}px ${fontFamily}`;
    return (t) => measureCtx.measureText(t).width;
  }
  /** Kelimeleri genişliğe göre satırlara böler; tek başına sığmayan kelime varsa Infinity döner (o boyut kullanılmaz). */
  function measuredLines(text, width, measure) {
    let lines = 1, cur = 0; const space = measure(" ");
    for (const word of text.split(/\s+/).filter(Boolean)) {
      const w = measure(word);
      if (w > width) return Infinity;
      if (!cur) cur = w; else if (cur + space + w <= width) cur += space + w; else { lines++; cur = w; }
    }
    return lines;
  }
  function fitFontSize(boxW, boxH, text, minPx, maxPx, scale, style, fontFamily) {
    const lo = Math.max(4, Math.round(minPx * scale));
    const hi = Math.max(lo, Math.round(maxPx * scale));
    for (let size = hi; size >= lo; size--) {
      const measure = measurer(size, style, fontFamily);
      const lines = measure ? measuredLines(text, boxW, measure) : countLines(text, Math.floor(boxW / (size * 0.56)));
      if (lines * size * 1.15 <= boxH) return size;
    }
    return lo;
  }
  /** sRGB bileşeninden (0–255) göreli parlaklık (WCAG). */
  function channel(v) { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }
  function luminance(r, g, b) { return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b); }
  function contrast(a, b) { return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); }
  /**
   * Balon kutusunun altındaki RGBA pikselleri (Uint8ClampedArray benzeri) için arka plan/metin rengi seçer.
   * Yazı pikselleri azınlıkta olduğundan parlaklık ortancası zemini temsil eder; zemin rengi ortancanın
   * tarafındaki piksellerin ortalamasıdır. Metin rengi, zeminle daha yüksek kontrast veren siyah ya da beyazdır.
   */
  function balloonColors(px, width, height) {
    const n = Math.floor((px?.length ?? 0) / 4);
    if (!n) return null;
    const lum = new Float32Array(n);
    for (let i = 0; i < n; i++) lum[i] = luminance(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]);
    const sorted = Float32Array.from(lum).sort();
    const median = sorted[n >> 1], dark = median < 0.18;
    let r = 0, g = 0, b = 0, k = 0;
    for (let i = 0; i < n; i++) {
      // Zemin tarafındaki pikseller: açık zeminde ortancadan çok koyu olmayanlar, koyu zeminde çok açık olmayanlar.
      if (dark ? lum[i] <= median * 2 + 0.02 : lum[i] >= median * 0.6) { r += px[i * 4]; g += px[i * 4 + 1]; b += px[i * 4 + 2]; k++; }
    }
    if (!k) return null;
    r = Math.round(r / k); g = Math.round(g / k); b = Math.round(b / k);
    const L = luminance(r, g, b), fg = contrast(L, 0) >= contrast(L, 1) ? "#111111" : "#ffffff";
    const hex = v => Math.round(v).toString(16).padStart(2, "0"), color = rgb => `#${rgb.map(hex).join("")}`;
    const result = { bg: color([r, g, b]), fg, dark: fg === "#ffffff", luminance: L };
    // Kenar örnekleri güvenilir ve sakin iki ton gösteriyorsa, arkadaki düz dikdörtgen yerine ince gradient kullan.
    if (Number.isInteger(width) && Number.isInteger(height) && width >= 8 && height >= 8 && width * height <= n) {
      const edge = (side) => {
        const strip = Math.max(2, Math.round((side === "top" || side === "bottom" ? height : width) * 0.08));
        const values = [];
        if (side === "top" || side === "bottom") {
          const y0 = side === "top" ? 0 : height - strip;
          for (let y = y0; y < y0 + strip; y++) for (let x = 0; x < width; x++) { const p = (y * width + x) * 4; values.push([px[p], px[p + 1], px[p + 2]]); }
        } else {
          const x0 = side === "left" ? 0 : width - strip;
          for (let y = 0; y < height; y++) for (let x = x0; x < x0 + strip; x++) { const p = (y * width + x) * 4; values.push([px[p], px[p + 1], px[p + 2]]); }
        }
        const avg = [0, 0, 0]; for (const rgb of values) for (let c = 0; c < 3; c++) avg[c] += rgb[c] / values.length;
        const rms = Math.sqrt(values.reduce((sum, rgb) => sum + rgb.reduce((s, v, c) => s + (v - avg[c]) ** 2, 0), 0) / (values.length * 3));
        return {avg, rms};
      };
      const top = edge("top"), bottom = edge("bottom"), left = edge("left"), right = edge("right");
      const vertical = Math.max(...top.avg.map((v, i) => Math.abs(v - bottom.avg[i]))), horizontal = Math.max(...left.avg.map((v, i) => Math.abs(v - right.avg[i])));
      const pair = vertical >= horizontal ? [top, bottom, "180deg"] : [left, right, "90deg"];
      const difference = Math.max(...pair[0].avg.map((v, i) => Math.abs(v - pair[1].avg[i])));
      if (difference >= 7 && difference <= 42 && Math.max(pair[0].rms, pair[1].rms) <= 13) {
        result.background = `linear-gradient(${pair[2]}, ${color(pair[0].avg)}, ${color(pair[1].avg)})`;
      }
    }
    return result;
  }
  const DEFAULT_TEXT_STYLE = Object.freeze({weight: 700, italic: false});
  function percentile(hist, total, q) {
    let count = 0;
    for (let i = 0; i < hist.length; i++) {
      count += hist[i];
      if (count >= total * q) return i;
    }
    return hist.length - 1;
  }
  /** Satır kırpıntısından mürekkep, çizgi kalınlığı ve eğim için yaklaşık ölçü alır. */
  function measureInk({data, width, height}) {
    const n = width * height;
    if (width < 35 || height < 12 || n > 384 * 64 || data.length < n * 4) return null;
    const gray = new Uint8Array(n), hist = new Uint32Array(256);
    let opaque = 0;
    for (let i = 0; i < n; i++) {
      const p = i * 4;
      if (data[p + 3] < 128) continue;
      const v = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
      gray[i] = v;
      hist[v]++;
      opaque++;
    }
    if (opaque < n * 0.9) return null;
    const bg = percentile(hist, opaque, 0.5);
    const shadow = bg - percentile(hist, opaque, 0.07);
    const highlight = percentile(hist, opaque, 0.93) - bg;
    const range = Math.max(shadow, highlight);
    if (range < 55 || Math.min(shadow, highlight) > range * 0.65) return null;
    const direction = shadow > highlight ? 1 : -1;
    const mask = new Uint8Array(n), rows = new Uint16Array(height);
    let ink = 0;
    for (let i = 0; i < n; i++) {
      if (data[i * 4 + 3] < 128 || direction * (bg - gray[i]) < range * 0.6) continue;
      mask[i] = 1;
      rows[Math.floor(i / width)]++;
      ink++;
    }
    if (ink < n * 0.07 || ink > n * 0.47) return null;
    const top = percentile(rows, ink, 0.04), bottom = percentile(rows, ink, 0.96);
    const inkHeight = bottom - top + 1;
    if (inkHeight < 12 || width < inkHeight * 2.2) return null;
    const horizontal = new Uint16Array(n), strokes = new Uint32Array(height + 1);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width;) {
        const start = x, row = y * width;
        if (!mask[row + x]) { x++; continue; }
        while (x < width && mask[row + x]) x++;
        horizontal.fill(x - start, row + start, row + x);
      }
    }
    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height;) {
        const start = y;
        if (!mask[y * width + x]) { y++; continue; }
        while (y < height && mask[y * width + x]) y++;
        for (let j = start; j < y; j++) strokes[Math.min(y - start, horizontal[j * width + x])]++;
      }
    }
    // Eğik harflerde aynı dikey kenar, alt satırda birkaç piksel sola kayar.
    const step = Math.max(3, Math.round(inkHeight * 0.24));
    const limit = Math.ceil(step * 0.5), score = new Int32Array(limit * 2 + 1);
    const edge = (x, y) => mask[y * width + x] - mask[y * width + x - 1];
    for (let y = top; y + step <= bottom; y++) {
      for (let x = limit + 1; x < width - limit; x++) {
        const sign = edge(x, y);
        if (!sign) continue;
        for (let dx = -limit; dx <= limit; dx++) {
          if (edge(x + dx, y + step) === sign) score[dx + limit]++;
        }
      }
    }
    const peak = Math.max(...score), index = score.indexOf(peak);
    const straight = score[limit], mirror = score[2 * limit - index];
    const italic = peak >= inkHeight * 2 && limit - index >= Math.max(1, step * 0.15)
      && peak > straight * 1.22 && peak > mirror * 1.22;
    return {ratio: percentile(strokes, ink, 0.53) / inkHeight, italic};
  }
  function estimateTextStyle(samples) {
    const lines = samples.slice(0, 3).map(measureInk).filter(Boolean);
    if (!lines.length) return null;
    const thickness = lines.map(l => l.ratio).sort((a, b) => a - b)[Math.floor(lines.length / 2)];
    return {
      weight: thickness < 0.155 ? 400 : thickness >= 0.22 ? 800 : 700,
      italic: lines.filter(line => line.italic).length > lines.length / 2
    };
  }
  const toRGB = hex => /^#[\da-f]{6}$/i.test(hex || "")
    ? [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)) : null;
  const toHex = rgb => "#" + rgb.map(v => Math.round(v).toString(16).padStart(2, "0")).join("");
  const colorDistance = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
  const colorContrast = (a, b) => contrast(luminance(...a), luminance(...b));

  function isBlend(pixel, base, ink) {
    const dr = ink[0] - base[0], dg = ink[1] - base[1], db = ink[2] - base[2];
    const t = ((pixel[0] - base[0]) * dr + (pixel[1] - base[1]) * dg + (pixel[2] - base[2]) * db)
      / (dr * dr + dg * dg + db * db);
    return t > 0 && t < 1 &&
      Math.abs(pixel[0] - base[0] - t * dr) <= 18 &&
      Math.abs(pixel[1] - base[1] - t * dg) <= 18 &&
      Math.abs(pixel[2] - base[2] - t * db) <= 18;
  }

  /** Kırpıntıdaki baskın düz renkleri ayırır. Kenar yumuşatmasının ara tonları ana renklerden daha seyrektir. */
  function sampleInk({data, width, height}, background) {
    const size = width * height;
    if (width < 20 || height < 10 || size > 384 * 64 || data.length < size * 4) return null;
    const bins = new Map();
    for (let i = 0; i < size * 4; i += 4) {
      if (data[i + 3] < 200) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const key = (r >> 4) * 256 + (g >> 4) * 16 + (b >> 4);
      const bin = bins.get(key) || {n: 0, r: 0, g: 0, b: 0};
      bin.n++; bin.r += r; bin.g += g; bin.b += b;
      bins.set(key, bin);
    }
    const palette = [...bins.values()].map(({n, r, g, b}) => ({n, rgb: [r / n, g / n, b / n]}))
      .sort((a, b) => b.n - a.n);
    const backdrop = palette[0];
    if (!backdrop || backdrop.n < size * 0.44 || colorDistance(backdrop.rgb, background) > 35) return null;
    const accents = palette.filter(color => colorDistance(color.rgb, backdrop.rgb) >= 55);
    const first = accents[0];
    if (!first || first.n < size * 0.025) return null;
    const second = accents.find(color => color.n >= size * 0.015
      && colorDistance(color.rgb, first.rgb) >= 55 && !isBlend(color.rgb, backdrop.rgb, first.rgb));
    const labels = new Uint8Array(size);
    let firstCount = 0, secondCount = 0, blended = 0, inkCount = 0, bgCount = 0;
    for (let i = 0; i < size; i++) {
      const p = i * 4;
      if (data[p + 3] < 200) continue;
      const rgb = [data[p], data[p + 1], data[p + 2]];
      if (colorDistance(rgb, backdrop.rgb) <= 30) { labels[i] = 1; bgCount++; continue; }
      inkCount++;
      if (colorDistance(rgb, first.rgb) <= 24) { labels[i] = 2; firstCount++; }
      else if (second && colorDistance(rgb, second.rgb) <= 24) { labels[i] = 3; secondCount++; }
      else if (isBlend(rgb, backdrop.rgb, first.rgb)) blended++;
    }
    if (bgCount < size * 0.47 || inkCount > size * 0.53 || bgCount + inkCount < size * 0.9) return null;
    if (second && firstCount + secondCount >= inkCount * 0.7
        && colorContrast(first.rgb, second.rgb) >= 4.5) {
      const boundary = [[0, 0, 0, 0], [0, 0, 0, 0]];
      // Yumuşatılmış kenardaki karışım tonlarını en fazla üç piksel boyunca geç.
      // Arka plana ulaşıldığında durduğumuz için komşu ama ayrı harfler birleşmez.
      const neighbor = (i, step, length) => {
        for (let n = 1; n <= Math.min(3, length); n++) {
          const j = i + n * step, found = labels[j];
          if (found) return found;
          if (data[j * 4 + 3] < 200) break;
        }
        return 0;
      };
      for (let i = 0; i < size; i++) {
        const label = labels[i];
        if (label < 2) continue;
        const x = i % width, y = Math.floor(i / width), row = boundary[label - 2];
        if (x > 0) row[neighbor(i, -1, x)]++;
        if (x + 1 < width) row[neighbor(i, 1, width - 1 - x)]++;
        if (y > 0) row[neighbor(i, -width, y)]++;
        if (y + 1 < height) row[neighbor(i, width, height - 1 - y)]++;
      }
      // Dolgu çoğunlukla kontura, kontur ise hem dolguya hem arka plana komşu olmalı.
      for (const [a, b] of [[0, 1], [1, 0]]) {
        const inner = boundary[a], outer = boundary[b];
        const fill = a === 0 ? first.rgb : second.rgb, outline = b === 0 ? first.rgb : second.rgb;
        if (inner[b + 2] >= 18 && inner[b + 2] >= inner[0] + inner[1] * 4
            && outer[1] + outer[0] >= inner[b + 2] * 0.35
            && (colorContrast(outline, background) >= 3 || colorContrast(fill, background) >= 4.5)) {
          return {fill, outline};
        }
      }
    }
    // Dağınık tonlar ve karma renkli satırlar okunaklı standart rengi korur.
    if (firstCount + blended < inkCount * 0.75 || colorContrast(first.rgb, background) < 4.5) return null;
    return {fill: first.rgb};
  }

  function estimateInkColors(samples, bg) {
    const background = toRGB(snap(bg));
    if (!background) return null;
    const crops = samples.slice(0, 3);
    const lines = crops.map(sample => sampleInk(sample, background)).filter(Boolean);
    const agrees = (a, b) => colorDistance(a.fill, b.fill) <= 25
      && Boolean(a.outline) === Boolean(b.outline)
      && (!a.outline || colorDistance(a.outline, b.outline) <= 25);
    const selected = lines.find(a => lines.filter(b => agrees(a, b)).length > crops.length / 2);
    if (!selected) return null;
    return {fill: toHex(selected.fill), ...(selected.outline && {outline: toHex(selected.outline)})};
  }
  const HOST_ID = "mangaflow-root";
  /** Sitenin "!important" kuralları (div kenarlığı, boşluk, boyut sınırı) kutuları bozmasın: satır içi !important onları yener. */
  function guard(node) {
    for (const [k, v] of [["border", "0"], ["margin", "0"], ["min-width", "0"], ["min-height", "0"], ["max-width", "none"], ["max-height", "none"], ["float", "none"], ["transform", "none"], ["filter", "none"]]) node.style.setProperty(k, v, "important");
  }
  /** Neredeyse beyaz/siyah zemini (JPEG gürültüsü) tam beyaz/siyaha yuvarlar; yoksa yumuşak kenarda soluk bir kare seçilir. */
  function snap(bg) {
    const m = /^#([0-9a-f]{6})$/i.exec(bg || "#ffffff");
    if (!m) return bg;
    const v = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
    if (v.every((c) => c >= 240)) return "#ffffff";
    if (v.every((c) => c <= 16)) return "#000000";
    return bg;
  }
  // Türkçe karakterleri tam destekleyen, okunaklı sistem yazı tipleri (Windows: Segoe UI, macOS: SF, Linux/Android: Roboto/Noto).
  const FONT = '"Segoe UI Variable Display","Segoe UI",-apple-system,BlinkMacSystemFont,Roboto,"Noto Sans","Helvetica Neue",Arial,sans-serif';
  function fontStack(family) {
    // Girdi tek bir yerel aile adıdır. Virgül ve tırnaklar yeni bir CSS değeri başlatamaz.
    if (!family || family.length > 80 || /[\x00-\x1f\x7f]/.test(family)) return FONT;
    return '"' + family.replace(/["\\]/g, char => '\\' + char) + '",' + FONT;
  }
  const REDUCED_MOTION = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  class OverlayRenderer {
    host;
    layers = /* @__PURE__ */ new Map();
    ro;
    raf = 0;
    showOriginal = false;
    fontScale = 1;
    matchTextStyle = true;
    overlayFont = '';
    loadingFonts = new Set();
    matchTextColor = true;
    onEdit;
    onWindow = () => this.schedule();
    constructor(options = {}) {
      this.onEdit = typeof options.onEdit === "function" ? options.onEdit : undefined;
      this.host = document.createElement("div");
      this.host.id = HOST_ID;
      Object.assign(this.host.style, { position: "absolute", top: "0", left: "0", width: "0", height: "0", zIndex: "2147483000", pointerEvents: "none" });
      document.documentElement.appendChild(this.host);
      this.ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => this.schedule()) : void 0;
      // Kaydırmada yalnızca ekrandaki ve ekrana yakın katmanlar ölçülür; uzun bölümde her görsel için düzen hesabı yapılmaz.
      this.visible = new Set();
      this.io = typeof IntersectionObserver !== "undefined" ? new IntersectionObserver((entries) => {
        for (const e of entries) {
          if (e.isIntersecting) this.visible.add(e.target);
          else this.visible.delete(e.target);
        }
        this.schedule();
      }, { rootMargin: "300px 0px" }) : void 0;
      window.addEventListener("resize", this.onWindow, { passive: true });
      window.addEventListener("scroll", this.onWindow, { passive: true });
      window.visualViewport?.addEventListener("resize", this.onWindow);
    }
    get layerCount() {
      return this.layers.size;
    }
    has(img) {
      return this.layers.has(img);
    }
    setShowOriginal(v) {
      if (this.showOriginal === v) return;
      this.showOriginal = v;
      this.host.style.display = v ? "none" : "";if(!v)this.schedule();
    }
    setFontScale(s) {
      if (this.fontScale === s) return;
      this.fontScale = s;
      for (const l of this.layers.values()) l.lastW = -1;
      this.schedule();
    }
    setMatchTextStyle(enabled) {
      if (this.matchTextStyle === enabled) return;
      this.matchTextStyle = enabled;
      for (const layer of this.layers.values()) layer.lastW = -1;
      this.schedule();
    }
    setOverlayFont(family) {
      if (this.overlayFont === family) return;
      this.overlayFont = family;
      for (const layer of this.layers.values()) layer.lastW = -1;
      this.schedule();
    }
    fontFor(balloon) {
      const fonts = globalThis.MangaFlowFonts;
      const choice = this.overlayFont || (this.matchTextStyle ? balloon.mangaFont : '');
      if (choice === '@system') return {stack: FONT};
      const bundled = fonts?.find(choice);
      if (!bundled) return {stack: fontStack(choice)};
      if (fonts.isLoaded(bundled)) return {stack: fontStack(bundled.family), bundled};
      if (!this.loadingFonts.has(choice)) {
        this.loadingFonts.add(choice);
        void fonts.ensure(bundled).then(ready => {
          this.loadingFonts.delete(choice);
          if (!ready || !this.host.isConnected) return;
          for (const layer of this.layers.values()) layer.lastW = -1;
          this.schedule();
        });
      }
      return {stack: FONT};
    }
    setMatchTextColor(enabled) {
      if (this.matchTextColor === enabled) return;
      this.matchTextColor = enabled;
      for (const layer of this.layers.values()) layer.lastW = -1;
      this.schedule();
    }
    /** Çevirisi henüz gelmemiş (tr boş) balonlar çizilmez; aşamalı gösterimde aynı görsel çeviriler geldikçe yeniden çizilir. */
    render(img, bubbles) {
      // Yeni çeviri gelince kullanıcının düzeltmesi korunur; düzenleme sürüyorsa yeni çeviri düzenleme bitince çizilir.
      const old = this.layers.get(img), known = new Set(old?.bubbles.map((b) => b.id));
      if (old?.spans.some((d) => d.dataset.editing)) { old.next = bubbles; return; }
      const edits = new Map((old?.bubbles || []).filter((b) => b.edited).map((b) => [b.id, b.tr]));
      if (edits.size) bubbles = bubbles.map((b) => edits.has(b.id) ? { ...b, tr: edits.get(b.id), edited: true, issue: null } : b);
      this.remove(img);
      bubbles = bubbles.filter((b) => typeof b.tr === "string" && b.tr);
      if (bubbles.length === 0 || !img.isConnected) return;
      const el = document.createElement("div");
      el.style.all = "initial";
      guard(el);
      el.style.position = "absolute";
      el.style.overflow = "hidden";
      const spans = bubbles.map((b, index) => {
        const d = document.createElement("div");
        d.style.all = "initial";   // Sitenin CSS'i (div kuralları, yazı tipi, kenarlık) kutuları bozmasın.
        Object.assign(d.style, {
          position: "absolute",
          boxSizing: "border-box",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          textAlign: "center",
          padding: "3px 6px",
          background: /^linear-gradient\((?:90|180)deg, #[\da-f]{6}, #[\da-f]{6}\)$/i.test(b.background || "") ? b.background : snap(b.bg),
          color: b.fg ?? "#111111",
          fontFamily: FONT,
          lineHeight: "1.15",
          letterSpacing: "0.005em",
          overflow: "hidden",
          pointerEvents: "auto",
          cursor: "text",
          transition: "box-shadow .15s ease"
        });
        guard(d);
        d.lang = "tr";
        d.title = b.text + " (çift tıklayarak düzelt)";
        const t = document.createElement("span");
        t.style.all = "initial";
        Object.assign(t.style, { display: "block", font: "inherit", color: "inherit", lineHeight: "inherit", letterSpacing: "inherit", textAlign: "center", overflowWrap: "break-word", hyphens: "manual", textWrap: "balance", outline: "none", whiteSpace: "pre-wrap" });
        t.textContent = b.tr;
        d.appendChild(t);
        // Düşük güvenli OCR veya şüpheli çeviri (sayı/ad farklı): kesikli çerçeve yerine köşede küçük turuncu nokta.
        if (b.confidence < 65 || b.issue) { const dot = document.createElement("span"); dot.style.all = "initial"; Object.assign(dot.style, { position: "absolute", top: "3px", right: "3px", width: "6px", height: "6px", borderRadius: "50%", background: "#f59e0b", boxShadow: "0 0 0 1.5px " + snap(b.bg) }); dot.title = b.issue ? "Çeviriyi kontrol edin: " + b.issue : "OCR emin değil; metin hatalı olabilir"; d.appendChild(dot); }
        d.addEventListener("mouseenter", () => { if (!d.dataset.editing) d.style.boxShadow = d.dataset.glow + ", 0 0 0 2px #8b5cf6aa"; });
        d.addEventListener("mouseleave", () => { if (!d.dataset.editing) d.style.boxShadow = d.dataset.glow; });
        d.addEventListener("dblclick", (e) => { e.preventDefault(); e.stopPropagation(); this.edit(d, t, b, img, index); });
        el.appendChild(d);
        // Yumuşak belirme (yalnızca saydamlık: konum/boyut değişmez).
        if (!REDUCED_MOTION && d.animate && !known.has(b.id)) d.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: "ease-out" });
        return d;
      });
      this.host.appendChild(el);
      const layer = { img, el, bubbles, spans, lastW: -1, lastH: -1 };
      this.layers.set(img, layer);
      this.ro?.observe(img);
      this.io?.observe(img);
      this.position(layer);
    }
    /** Kutunun içinde düzenleme: Enter kaydeder, Esc vazgeçer, Shift+Enter yeni satır. Tuşlar siteye (sayfa kısayolları) gitmez. */
    edit(d, t, b, img, index) {
      if (d.dataset.editing) return;
      const before = t.textContent;
      d.dataset.editing = "1";
      d.style.boxShadow = d.dataset.glow + ", 0 0 0 2px #8b5cf6";
      t.contentEditable = "plaintext-only";
      t.focus();
      getSelection()?.selectAllChildren(t);
      const stop = (e) => e.stopPropagation();
      const finish = (save) => {
        t.removeEventListener("keydown", key, true); t.removeEventListener("blur", blur);
        for (const k of ["keyup", "keypress", "input"]) t.removeEventListener(k, stop, true);
        t.contentEditable = "false"; delete d.dataset.editing; d.style.boxShadow = d.dataset.glow;
        const text = t.textContent.trim();
        if (save && text) {
          if (text !== before) {
            b.edited = true;
            b.tr = text;
            try { this.onEdit?.(img, b, index, text); } catch (error) { console.error("MangaFlow düzenleme kaydı başarısız", error); }
          }
          t.textContent = text;
        } else t.textContent = before;
        const l = [...this.layers.values()].find((x) => x.el === d.parentElement);
        if (l?.next) { const next = l.next; l.next = null; this.render(l.img, next); }
        else if (l) { l.lastW = -1; this.position(l); }
      };
      const key = (e) => { e.stopPropagation(); if (e.key === "Escape") { e.preventDefault(); finish(false); } else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); finish(true); } };
      const blur = () => finish(true);
      t.addEventListener("keydown", key, true); t.addEventListener("blur", blur);
      for (const k of ["keyup", "keypress", "input"]) t.addEventListener(k, stop, true);
    }
    remove(img) {
      const l = this.layers.get(img);
      if (!l) return;
      l.el.remove();
      this.layers.delete(img);
      this.ro?.unobserve(img);
      this.io?.unobserve(img);
      this.visible.delete(img);
    }
    clear() {
      for (const img of [...this.layers.keys()]) this.remove(img);
    }
    destroy() {
      this.clear();
      cancelAnimationFrame(this.raf);
      this.ro?.disconnect();
      this.io?.disconnect();
      window.removeEventListener("resize", this.onWindow);
      window.removeEventListener("scroll", this.onWindow);
      window.visualViewport?.removeEventListener("resize", this.onWindow);
      this.host.remove();
    }
    schedule() {
      if (this.raf) return;
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        if (this.showOriginal) return;
        const vh = window.innerHeight;
        const candidates = this.io ? [...this.visible] : [...this.layers.keys()];
        for (const img of candidates) {
          const l = this.layers.get(img);
          if (!l) continue;
          if (!img.isConnected) {
            this.remove(img);
            continue;
          }
          const r = img.getBoundingClientRect();
          if (r.bottom <= 0 || r.top >= vh) continue;
          this.position(l, r);
        }
      });
    }
    position(l, r = l.img.getBoundingClientRect()) {
      let W=r.width,H=r.height;let ox=0,oy=0;const cs=getComputedStyle(l.img);const nw=l.img.naturalWidth,nh=l.img.naturalHeight;
      if(['contain','cover','scale-down','none'].includes(cs.objectFit)){let scale=cs.objectFit==='cover'?Math.max(W/nw,H/nh):Math.min(W/nw,H/nh);if(cs.objectFit==='none')scale=1;if(cs.objectFit==='scale-down')scale=Math.min(1,scale);W=nw*scale;H=nh*scale;const pos=cs.objectPosition.split(' ');const frac=v=>v?.endsWith('%')?parseFloat(v)/100:0.5;ox=(r.width-W)*frac(pos[0]);oy=(r.height-H)*frac(pos[1]);}

      l.el.style.left = `${r.left + window.scrollX}px`;
      l.el.style.top = `${r.top + window.scrollY}px`;
      if (W === l.lastW && H === l.lastH) return;
      l.lastW = W;
      l.lastH = H;
      l.el.style.width = `${r.width}px`;
      l.el.style.height = `${r.height}px`;
      l.bubbles.forEach((b, i) => {
        const d = l.spans[i];
        if (!d) return;
        const padX = b.box.w * W * 0.06;
        const padY = b.box.h * H * 0.12;
        const w = b.box.w * W + padX * 2;
        const h = b.box.h * H + padY * 2;
        d.style.left = `${ox + b.box.x * W - padX}px`;
        d.style.top = `${oy + b.box.y * H - padY}px`;
        d.style.width = `${w}px`;
        d.style.height = `${h}px`;
        const {stack, bundled} = this.fontFor(b);
        const estimated = this.matchTextStyle && b.textStyle ? b.textStyle : DEFAULT_TEXT_STYLE;
        const style = bundled ? {weight: 400, italic: !bundled.slanted && estimated.italic} : estimated;
        const size = fitFontSize(w - 12, h - 6, b.tr, 4, 40, this.fontScale, style, stack), bg = snap(b.bg);
        d.style.setProperty("font-family", stack, "important");
        d.style.setProperty("font-weight", String(style.weight), "important");
        d.style.setProperty("font-style", style.italic ? "italic" : "normal", "important");
        d.style.fontSize = `${size}px`;
        const ink = this.matchTextColor ? b.inkColors : null;
        const fill = toRGB(ink?.fill) ? ink.fill : b.fg ?? "#111111";
        const outline = toRGB(ink?.outline) ? ink.outline : null;
        const text = d.firstElementChild;
        d.style.setProperty("color", fill, "important");
        if (outline) {
          const radius = Math.max(1, Math.min(2.5, size * 0.075));
          const positions = [[-1,0],[1,0],[0,-1],[0,1],[-0.7,-0.7],[-0.7,0.7],[0.7,-0.7],[0.7,0.7]];
          text.style.setProperty("text-shadow", positions.map(([x,y]) => `${(x*radius).toFixed(1)}px ${(y*radius).toFixed(1)}px 0 ${outline}`).join(", "), "important");
        } else {
          text.style.removeProperty("text-shadow");
        }
        // Balon gibi yuvarlak köşe ve kendi renginde yumuşak kenar: kutu balonun içine karışır, sert dikdörtgen görünmez.
        d.style.borderRadius = `${Math.round(Math.min(18, Math.min(w, h) * 0.3))}px`;
        const f = Math.round(Math.max(2, Math.min(10, Math.min(w, h) * 0.12)));
        d.dataset.glow = `0 0 ${f}px ${Math.ceil(f / 2)}px ${bg}`;
        if (!d.dataset.editing) d.style.boxShadow = d.dataset.glow;
        d.style.textShadow = `0 0 2px ${bg}, 0 0 1px ${bg}`;
      });
    }
  }

 globalThis.MangaFlowOverlay={OverlayRenderer,HOST_ID,balloonColors,luminance,estimateTextStyle,estimateInkColors};
})();
