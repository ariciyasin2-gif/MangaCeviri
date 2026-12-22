(function(){
  const LINE_HEIGHT = 1.15, LETTER_SPACING = 0.005, SOFT_HYPHEN = "­";
  // Kutu OCR kutusundan bu oranlarda taşar. Çeviri READABLE_PX'in (yazı ölçeği 1) altına düşecekse önce hecelenir, sonra kutu büyür.
  const PAD_X = 0.06, PAD_Y = 0.12, READABLE_PX = 10;
  const VOWELS = "aeıioöuüâîûAEIİOÖUÜÂÎÛ";
  const isLetter = c => /[\p{L}\p{M}]/u.test(c);
  /** Türkçe hece sınırları: ünlüden önceki tek ünsüz yeni heceyi başlatır (ka-pı, Türk-çe, sa-at). Satır sonu ve başında en az iki harf kalır. */
  function syllableBreaks(word) {
    const chars = [...word], breaks = [];
    let previous = -1;
    for (let i = 0; i < chars.length; i++) {
      if (!VOWELS.includes(chars[i])) continue;
      const at = i - previous > 1 ? i - 1 : i;
      if (previous >= 0 && chars.slice(previous + 1, i).every(isLetter) && !/\p{M}/u.test(chars[at])) breaks.push(at);
      previous = i;
    }
    const letters = (from, to) => chars.slice(from, to).filter(isLetter).length;
    return breaks.filter(at => letters(0, at) >= 2 && letters(at) >= 2);
  }
  /** Hece sınırlarına yumuşak tire koyar; tarayıcı tireyi yalnızca orada satır kırarsa gösterir. */
  function hyphenate(word) {
    const chars = [...word];
    for (const at of syllableBreaks(word).reverse()) chars.splice(at, 0, SOFT_HYPHEN);
    return chars.join("");
  }
  /** Satırın kırılmaz parçaları: kapanış noktalaması önceki kelimeyle kalır (tarayıcı "!" ve "..." önünde satır kırmaz). */
  function units(paragraph) {
    const out = [];
    for (const word of paragraph.split(" ")) {
      if (!word) continue;
      if (out.length && /^[.,!?;:…)\]}»”’]/.test(word)) out[out.length - 1] += " " + word;
      else out.push(word);
    }
    return out;
  }
  /** Gösterilen metin: yumuşak tireler atılır, boşluklar teklenir; elle girilen satır sonları (Shift+Enter) korunur ve sayılır. */
  const cleanText = text => String(text ?? "").replace(/­/g, "").replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").trim();
  const withSplits = (text, split) => text.split("\n").map(p => units(p).map(u => split.has(u) ? hyphenate(u) : u).join(" ")).join("\n");
  // Metin gerçek yazı tipiyle ölçülür (karakter sayısı tahmini kalın harflerde taşıyor, "efendim..!" gibi kelimeler bölünüyordu).
  // Kutudaki harf aralığı da eklenir; eksik ölçülen satır tarayıcıda alt satıra kayıp kutunun dışında kalıyordu.
  // Aynı kelimeler boyut denemelerinde, aşamalı gösterimde ve pencere boyutlanırken tekrar ölçülür; genişlikleri saklanır.
  let measureCtx, activeFont, widthCount = 0;
  const widths = new Map();
  function measurer(size, { weight, italic }, fontFamily) {
    if (measureCtx === undefined) {
      try { measureCtx = (typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(1, 1) : document.createElement("canvas")).getContext("2d") || null; }
      catch { measureCtx = null; }
    }
    if (!measureCtx) return null;
    const ctx = measureCtx, font = `${italic ? 'italic' : 'normal'} ${weight} ${size}px ${fontFamily}`;
    if (widthCount > 20000) { widths.clear(); widthCount = 0; }
    let known = widths.get(font);
    if (!known) widths.set(font, known = new Map());
    return (t) => {
      let width = known.get(t);
      if (width === undefined) {
        if (activeFont !== font) ctx.font = activeFont = font;
        width = ctx.measureText(t).width + [...t].length * size * LETTER_SPACING;
        known.set(t, width);
        widthCount++;
      }
      return width;
    };
  }
  const approximate = size => t => [...t].length * size * (0.56 + LETTER_SPACING);
  /**
   * Metni tarayıcı gibi açgözlü satırlara böler; satır sayısını ve hecelenen kelimeleri döner. Satıra tek başına sığmayan kelime
   * heceleme açıksa yazılı tireden ya da hece sınırından bölünür; değilse (veya tek hece bile sığmazsa) satır sayısı Infinity olur.
   */
  function breakLines(text, width, measure, hyphens) {
    const space = measure(" "), dash = measure("-"), split = new Set();
    let lines = 0;
    for (const paragraph of text.split("\n")) {
      lines++;
      let used = 0;
      for (const word of units(paragraph)) {
        const gap = used ? space : 0, w = measure(word);
        if (used + gap + w <= width) { used += gap + w; continue; }
        if (w <= width) { lines++; used = w; continue; }
        if (!hyphens) return {lines: Infinity, split};
        const chars = [...word], points = syllableBreaks(word).map(at => ({at, dash}));
        chars.forEach((c, i) => { if (c === "-" && i > 0 && i < chars.length - 1) points.push({at: i + 1, dash: 0}); });
        points.sort((a, b) => a.at - b.at).push({at: chars.length, dash: 0});
        // Heceler tek tek alt alta dizilmez: kelime yaklaşık her yedi harfte en çok bir tireyle bölünür.
        let start = 0, offset = gap ? used + gap : 0, allowed = Math.max(1, Math.floor(chars.filter(isLetter).length / 7));
        while (start < chars.length) {
          let end = null;
          for (const p of points) if (p.at > start && offset + measure(chars.slice(start, p.at).join("")) + p.dash <= width) end = p;
          if (!end) {
            if (!offset) return {lines: Infinity, split};
            lines++; offset = 0; continue;
          }
          if (end.at === chars.length) { used = offset + measure(chars.slice(start).join("")); break; }
          if (end.dash && --allowed < 0) return {lines: Infinity, split};
          lines++; offset = 0; start = end.at;
        }
        split.add(word);
      }
    }
    return {lines, split};
  }
  /** Kutuya sığan en büyük yazı boyutu; hiçbir boyut sığmazsa null. */
  function fitText(text, boxW, boxH, lo, hi, style, fontFamily, hyphens = false) {
    if (!text || !(boxW > 0 && boxH > 0)) return null;
    // Kelimelerin toplam genişliği satır sayısı × kutu genişliğini aşamaz: tarama bu alan sınırından başlar.
    const unit = (measurer(100, style, fontFamily) || approximate(100))(text.replace(/\s+/g, "")) / 100;
    let size = unit > 0 ? Math.min(hi, Math.floor(Math.sqrt(boxW * boxH / (unit * LINE_HEIGHT))) + 2) : hi;
    for (; size >= lo; size--) {
      const {lines, split} = breakLines(text, boxW, measurer(size, style, fontFamily) || approximate(size), hyphens);
      if (lines * size * LINE_HEIGHT <= boxH + 0.01) return {size, split};
    }
    return null;
  }
  /** OCR kutusu ve kenar payı (çizim koordinatında px). */
  function paddedBox(box, W, H) {
    const padX = box.w * W * PAD_X, padY = box.h * H * PAD_Y;
    return {x: box.x * W - padX, y: box.y * H - padY, w: box.w * W + padX * 2, h: box.h * H + padY * 2};
  }
  // İç boşluk büyük kutuda 6×3 px; küçük kutuda kenar payı kadar. Sabit 12 px küçük balonda yazı alanını OCR kutusundan daraltıyordu.
  const insetX = w => Math.min(6, w * PAD_X / (1 + 2 * PAD_X)), insetY = h => Math.min(3, h * PAD_Y / (1 + 2 * PAD_Y));
  /**
   * Kutuyu merkezinden k kat büyütür: görünen görsel alanından ve komşu kutuyla arasındaki boşluğun ortasından taşmaz
   * (iki komşu birbirine giremez), bir yanda yer yoksa öbür yana kayar. Sonuç özgün kutuyu her zaman kapsar.
   */
  function grow(base, k, area, obstacles) {
    let x0 = area.x0, x1 = area.x1, y0 = area.y0, y1 = area.y1;
    for (const o of obstacles) {
      const gx = Math.max(o.x - base.x - base.w, base.x - o.x - o.w), gy = Math.max(o.y - base.y - base.h, base.y - o.y - o.h);
      if (gx <= 0 && gy <= 0) continue;
      if (gx >= gy) { if (o.x > base.x) x1 = Math.min(x1, base.x + base.w + gx / 2); else x0 = Math.max(x0, base.x - gx / 2); }
      else if (o.y > base.y) y1 = Math.min(y1, base.y + base.h + gy / 2); else y0 = Math.max(y0, base.y - gy / 2);
    }
    const span = (start, size, lo, hi) => {
      const s = Math.max(size, Math.min(size * k, hi - lo));
      return [Math.min(Math.max(start + (size - s) / 2, lo), hi - s), s];
    };
    const [x, w] = span(base.x, base.w, x0, x1), [y, h] = span(base.y, base.h, y0, y1);
    return {x, y, w, h};
  }
  /**
   * Kutuları çizim koordinatında (px) yerleştirir ve yazı boyutunu seçer. Görsel kenarındaki kutu görünen alana kırpılır.
   * Çeviri okunaklı boyutun (özgün yazı zaten küçükse onun %90'ının) altında kalırsa önce uzun kelimeler hecelenir,
   * yetmezse kutu görünen alan içinde ve komşu balonlara girmeden adım adım büyütülür.
   */
  function layoutBalloons(items, area, others, {lo, hi, readable}) {
    const clip = b => {
      const x = Math.max(area.x0, b.x), y = Math.max(area.y0, b.y);
      return {x, y, w: Math.min(area.x1, b.x + b.w) - x, h: Math.min(area.y1, b.y + b.h) - y};
    };
    const rects = others.map(box => ({box, rect: clip(paddedBox(box, area.W, area.H))})).filter(o => o.rect.w > 0 && o.rect.h > 0);
    return items.map(({box, text, source, style, font}) => {
      const base = clip(paddedBox(box, area.W, area.H));
      if (!(base.w >= 1 && base.h >= 1)) return null;
      text = cleanText(text);
      const fit = (rect, value, hyphens, top = hi) => {
        const px = insetX(rect.w), py = insetY(rect.h);
        // 1 px pay: alt piksel yuvarlaması ve yumuşak tireler satırı taşırmasın.
        const result = fitText(value, rect.w - 2 * px - 1, rect.h - 2 * py, lo, top, style, font, hyphens);
        return result && {...rect, px, py, ...result};
      };
      let best = fit(base, text, false);
      if (!best || best.size < readable) {
        const original = source ? fit(base, cleanText(source), false) : null;
        const target = original ? Math.min(readable, original.size * 0.9) : readable;
        // Hecelenen metin özgün yazıdan büyük yazılmaz.
        const cap = Math.min(hi, Math.floor(Math.max(target, original?.size ?? hi)));
        const obstacles = rects.filter(o => o.box !== box).map(o => o.rect);
        const choose = (rect, plain) => {
          if (plain && plain.size >= target) return plain;
          const split = fit(rect, text, true, cap);
          return split && (!plain || split.size > plain.size) ? split : plain;
        };
        best = choose(base, best);
        for (const k of [1.12, 1.25, 1.4]) {
          if (best && best.size >= target) break;
          const rect = grow(base, k, area, obstacles), next = choose(rect, fit(rect, text, false));
          if (next && (!best || next.size > best.size)) best = next;
        }
        if (!best) {
          const rect = grow(base, 1.4, area, obstacles);
          return {...rect, px: insetX(rect.w), py: insetY(rect.h), size: lo, text};
        }
      }
      const {x, y, w, h, px, py, size, split} = best;
      return {x, y, w, h, px, py, size, text: split.size ? withSplits(text, split) : text};
    });
  }
  /** Hesaplanmış object-position ("50% 50%", "10px 0px", "calc(100% - 10px) 0%"): eksen başına oran ve px kayması. */
  function objectPosition(value) {
    const parts = [];
    let depth = 0, current = "";
    for (const ch of String(value || "")) {
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      if (/\s/.test(ch) && !depth) { if (current) parts.push(current); current = ""; }
      else current += ch;
    }
    if (current) parts.push(current);
    return [0, 1].map(i => {
      let ratio = 0, px = 0, found = false;
      for (const [, sign, number, unit] of (parts[i] || "").matchAll(/([+-]?)\s*([+-]?\d*\.?\d+(?:e[+-]?\d+)?)(%|px)/gi)) {
        const v = (sign === "-" ? -1 : 1) * parseFloat(number);
        found = true;
        if (unit === "%") ratio += v / 100; else px += v;
      }
      return found ? {ratio, px} : {ratio: 0.5, px: 0};
    });
  }
  /**
   * Görselin içerik kutusu ve resmin çizildiği alan (görünüm px). getBoundingClientRect kenarlık kutusunu verir: kenarlık ve
   * iç boşluk atlanır, ikisi de dönüşüm/zoom ölçeğiyle (ekrandaki boyut ÷ CSS boyutu) çarpılır; object-fit/position uygulanır.
   */
  function imageGeometry(rect, cs, img) {
    const num = v => parseFloat(v) || 0;
    const left = num(cs.borderLeftWidth) + num(cs.paddingLeft), right = num(cs.borderRightWidth) + num(cs.paddingRight);
    const top = num(cs.borderTopWidth) + num(cs.paddingTop), bottom = num(cs.borderBottomWidth) + num(cs.paddingBottom);
    const borderBox = cs.boxSizing === "border-box";
    const cssW = parseFloat(cs.width) + (borderBox ? 0 : left + right), cssH = parseFloat(cs.height) + (borderBox ? 0 : top + bottom);
    const sx = cssW > 0 ? rect.width / cssW : 1, sy = cssH > 0 ? rect.height / cssH : 1;
    const width = Math.max(0, rect.width - (left + right) * sx), height = Math.max(0, rect.height - (top + bottom) * sy);
    const g = {left: rect.left + left * sx, top: rect.top + top * sy, width, height, W: width, H: height, ox: 0, oy: 0};
    const nw = img.naturalWidth, nh = img.naturalHeight, fit = cs.objectFit;
    if (nw > 0 && nh > 0 && width > 0 && height > 0 && ["contain", "cover", "scale-down", "none"].includes(fit)) {
      // Ölçek CSS biriminde bulunur (none: doğal boyut), sonra ekran ölçeğine taşınır.
      const cw = width / sx, ch = height / sy, contain = Math.min(cw / nw, ch / nh);
      const scale = fit === "cover" ? Math.max(cw / nw, ch / nh) : fit === "none" ? 1 : fit === "scale-down" ? Math.min(1, contain) : contain;
      g.W = nw * scale * sx;
      g.H = nh * scale * sy;
      const [px, py] = objectPosition(cs.objectPosition);
      g.ox = (width - g.W) * px.ratio + px.px * sx;
      g.oy = (height - g.H) * py.ratio + py.px * sy;
    }
    return g;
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
  const motionQuery = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
  const reducedMotion = () => !!motionQuery?.matches;
  const RING = "0 0 0 2px #7c3aed, 0 0 0 4px #ffffffcc";
  /** Kutunun yumuşak kenarı; fare üstündeyken ya da düzenlenirken üstüne belirgin çerçeve gelir (ilk yazılan gölge üstte çizilir). */
  const setShadow = (d, state) => { d.style.boxShadow = state.editing || state.hover ? RING + ", " + state.glow : state.glow; };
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
    // Gözlenen ata öğeler ve onları izleyen katman sayısı.
    watched = new Map();
    onEdit;
    onWarning;
    peeking = false;
    onWindow = () => this.schedule();
    onFullscreen = () => { this.attach(); this.schedule(); };
    constructor(options = {}) {
      this.onEdit = typeof options.onEdit === "function" ? options.onEdit : undefined;
      this.onWarning = typeof options.onWarning === "function" ? options.onWarning : undefined;
      this.host = document.createElement("div");
      this.host.id = HOST_ID;
      Object.assign(this.host.style, { position: "absolute", top: "0", left: "0", width: "0", height: "0", zIndex: "2147483000", pointerEvents: "none" });
      this.attach();
      this.ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => this.schedule()) : void 0;
      // Kaydırmada yalnızca ekrandaki ve ekrana yakın katmanlar ölçülür; uzun bölümde her görsel için düzen hesabı yapılmaz.
      this.visible = new Set();
      this.io = typeof IntersectionObserver !== "undefined" ? new IntersectionObserver((entries) => {
        for (const e of entries) {
          if (e.isIntersecting) this.visible.add(e.target);
          else {
            this.visible.delete(e.target);
            // Artık izlenmeyen katman eski yerinde kalmasın: gizlenen ya da kayan sayfanın yazıları yeni sayfanın üstünde duruyordu.
            const l = this.layers.get(e.target);
            if (l && !l.states.some((s) => s.editing)) this.show(l, false);
          }
        }
        this.schedule();
      }, { rootMargin: "100% 0px" }) : void 0;
      // Sayfa görseli geçişsiz bir stil/sınıf değişikliğiyle kaydırabilir ya da gizleyebilir; boyut ve kaydırma olayı oluşmaz.
      this.mo = typeof MutationObserver !== "undefined" ? new MutationObserver(this.onWindow) : void 0;
      document.addEventListener("fullscreenchange", this.onFullscreen);
      window.addEventListener("resize", this.onWindow, { passive: true });
      // Yakalama aşaması: okuyucunun kendi kaydırma kabı (overflow: auto div) kaydığında da kutular taşınır.
      window.addEventListener("scroll", this.onWindow, { passive: true, capture: true });
      // Kaydırmalı okuyucularda sayfa transform geçişiyle yer değiştirir (boyut değişmez, kaydırma olmaz).
      window.addEventListener("transitionend", this.onWindow, true);
      window.visualViewport?.addEventListener("resize", this.onWindow);
    }
    /** Tam ekranda yalnızca tam ekran öğesinin içi görünür; katman kökü oraya taşınır. */
    attach() {
      const full = document.fullscreenElement;
      const parent = full && !/^(?:img|video|canvas|iframe|object|embed)$/i.test(full.tagName) ? full : document.documentElement;
      if (this.host.parentNode !== parent) parent.appendChild(this.host);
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
      this.toggleHost();
    }
    /** Tuş basılıyken özgün sayfayı gösterir; ayarı değiştirmez. */
    setPeek(v) {
      if (this.peeking === v) return;
      this.peeking = v;
      this.toggleHost();
    }
    toggleHost() {
      const hidden = this.showOriginal || this.peeking;
      this.host.style.display = hidden ? "none" : "";
      if (!hidden) this.schedule();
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
          if (!ready) this.onWarning?.(`“${choice}” yazı tipi yüklenemedi; standart yazı tipi kullanılıyor.`);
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
      if (old?.states.some((s) => s.editing)) { old.next = bubbles; return; }
      const edits = new Map((old?.bubbles || []).filter((b) => b.edited).map((b) => [b.id, b.tr]));
      if (edits.size) bubbles = bubbles.map((b) => edits.has(b.id) ? { ...b, tr: edits.get(b.id), edited: true, issue: null } : b);
      // Çevirisi olmayan balonlar (künye, sırası gelmemiş) çizilmez; büyüyen kutular yine de onların üstüne taşmaz.
      const others = bubbles.map((b) => b.box).filter((box) => box?.w > 0 && box?.h > 0);
      bubbles = bubbles.filter((b) => typeof b.tr === "string" && b.tr);
      if (bubbles.length === 0 || !img.isConnected) { this.remove(img); return; }
      // Ölçümler DOM'a dokunmadan yapılır; kutular eklendikten sonra ölçmek bütün sayfanın stilini yeniden hesaplatıyordu.
      this.attach();
      const tree = this.ancestry(img), measured = this.measure({img, ...tree});
      this.remove(img);
      const states = [];
      const el = document.createElement("div");
      el.style.all = "initial";
      guard(el);
      el.style.position = "absolute";
      el.style.overflow = "hidden";
      // "all: initial" tıklamayı açıyordu: katman görselin tamamını örtüp sayfa çevirme tıklamasını ve sağ tık menüsünü yutuyordu.
      el.style.setProperty("pointer-events", "none", "important");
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
          background: /^linear-gradient\((?:90|180)deg, #[\da-f]{6}, #[\da-f]{6}\)$/i.test(b.background || "") ? b.background : snap(b.bg),
          color: b.fg ?? "#111111",
          fontFamily: FONT,
          overflow: "hidden",
          pointerEvents: "auto",
          cursor: "text",
          transition: reducedMotion() ? "none" : "box-shadow .15s ease"
        });
        const state = { glow: "", editing: false, hover: false, dot: null };
        states.push(state);
        // Metin yine de taşarsa baş tarafı görünsün; ortalanmış taşma ilk satırı da keserdi.
        d.style.alignItems = "safe center";
        d.style.justifyContent = "safe center";
        d.style.setProperty("line-height", String(LINE_HEIGHT), "important");
        d.style.setProperty("letter-spacing", `${LETTER_SPACING}em`, "important");
        guard(d);
        d.lang = "tr";
        const doubt = b.edited ? "" : b.issue ? "Çeviriyi kontrol edin: " + b.issue : b.confidence < 65 ? "OCR emin değil; metin hatalı olabilir" : "";
        d.title = b.text + " (çift tıklayarak düzelt)" + (doubt && "\n" + doubt);
        const t = document.createElement("span");
        t.style.all = "initial";
        Object.assign(t.style, { display: "block", color: "inherit", textAlign: "center", hyphens: "manual", textWrap: "balance", outline: "none", whiteSpace: "pre-wrap" });
        // Esnek kutu öğesi en uzun kelimeden dar olamıyordu (min-width: auto): uzun kelime kutunun iki yanından kesiliyordu.
        // Sitenin span kuralları da yazı boyutunu ve satırı bozmasın.
        for (const [k, v] of [["font", "inherit"], ["letter-spacing", "inherit"], ["min-width", "0"], ["max-width", "100%"], ["margin", "0"], ["padding", "0"], ["overflow-wrap", "anywhere"]]) t.style.setProperty(k, v, "important");
        t.textContent = b.tr;
        d.appendChild(t);
        // Düşük güvenli OCR veya şüpheli çeviri (sayı/ad farklı): kesikli çerçeve yerine köşede küçük turuncu nokta.
        // Kullanıcının düzelttiği balonda gösterilmez.
        if (doubt) { const dot = state.dot = document.createElement("span"); dot.style.all = "initial"; Object.assign(dot.style, { position: "absolute", top: "3px", right: "3px", width: "6px", height: "6px", borderRadius: "50%", background: "#f59e0b", boxShadow: "0 0 0 1.5px " + snap(b.bg) }); dot.title = doubt; d.appendChild(dot); }
        d.addEventListener("mouseenter", () => { state.hover = true; setShadow(d, state); });
        d.addEventListener("mouseleave", () => { state.hover = false; setShadow(d, state); });
        d.addEventListener("dblclick", (e) => { e.preventDefault(); e.stopPropagation(); this.edit(d, t, b, img, index, state); });
        el.appendChild(d);
        // Yumuşak belirme (yalnızca saydamlık: konum/boyut değişmez).
        if (!reducedMotion() && d.animate && !known.has(b.id)) d.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: "ease-out" });
        return d;
      });
      this.host.appendChild(el);
      const layer = { img, el, bubbles, spans, states, others, boxes: [], lastW: -1, lastH: -1, ...tree };
      this.layers.set(img, layer);
      this.ro?.observe(img);
      const attributes = { attributes: true, attributeFilter: ["style", "class", "hidden"] };
      this.mo?.observe(img, attributes);
      for (const node of layer.ancestors) {
        const n = this.watched.get(node) || 0;
        if (!n) { this.ro?.observe(node); this.mo?.observe(node, attributes); }
        this.watched.set(node, n + 1);
      }
      this.io?.observe(img);
      this.apply(layer, measured);
    }
    /**
     * Görselin ataları izlenir: üstteki içerik büyüyünce ya da kaydırma çubuğu çıkınca görsel, kendi boyutu değişmeden kayar.
     * Görseli kırpan kaplar (overflow ≠ visible) ayrıca tutulur; katman onların dışına (site başlığı vb. üstüne) taşmaz.
     */
    ancestry(img) {
      const ancestors = [], clippers = [], own = getComputedStyle(img).position;
      let skip = own === "absolute", done = own === "fixed";
      for (let node = img.parentElement; node; node = node.parentElement) {
        ancestors.push(node);
        if (done || node === document.body || node === document.documentElement) continue;
        const cs = getComputedStyle(node), x = cs.overflowX !== "visible", y = cs.overflowY !== "visible";
        // Mutlak konumlu öğeyi yalnızca kapsayıcı bloğu ve onun ataları kırpar.
        if (skip && (cs.position !== "static" || cs.transform !== "none")) skip = false;
        if (!skip && (x || y)) clippers.push({node, x, y});
        if (cs.position === "fixed") done = true;
        else if (cs.position === "absolute") skip = true;
      }
      return {ancestors, clippers};
    }
    /** Katmanı kırpan kapların görünen alanı (katman kenarlarından içeri, px). */
    clip(l, g) {
      let x0 = -Infinity, y0 = -Infinity, x1 = Infinity, y1 = Infinity;
      for (const {node, x, y} of l.clippers) {
        if (!node.isConnected) continue;
        const q = node.getBoundingClientRect(), left = q.left + node.clientLeft, top = q.top + node.clientTop;
        if (x) { x0 = Math.max(x0, left); x1 = Math.min(x1, left + node.clientWidth); }
        if (y) { y0 = Math.max(y0, top); y1 = Math.min(y1, top + node.clientHeight); }
      }
      const inset = [y0 - g.top, g.left + g.width - x1, g.top + g.height - y1, x0 - g.left].map((v) => Math.max(0, v));
      return inset.some((v) => v > 0) ? `inset(${inset.map((v) => `${v}px`).join(" ")})` : "";
    }
    show(l, on) {
      if (l.shown === on) return;
      l.shown = on;
      l.el.style.setProperty("display", on ? "block" : "none", "important");
    }
    /** Kutunun içinde düzenleme: Enter kaydeder, Esc vazgeçer, Shift+Enter yeni satır. Tuşlar siteye (sayfa kısayolları) gitmez. */
    edit(d, t, b, img, index, state) {
      if (state.editing) return;
      // Düzenlenen metin yumuşak tiresiz özgün çeviridir.
      const before = b.tr;
      t.textContent = before;
      state.editing = true;
      setShadow(d, state);
      // Yazarken metin kutudan uzunsa kaydırılabilir ve komşu kutunun altında kalmaz.
      d.style.overflow = "auto";
      d.style.zIndex = "1";
      t.contentEditable = "plaintext-only";
      t.focus();
      getSelection()?.selectAllChildren(t);
      const stop = (e) => e.stopPropagation();
      const finish = (save) => {
        t.removeEventListener("keydown", key, true); t.removeEventListener("blur", blur);
        for (const k of ["keyup", "keypress", "input"]) t.removeEventListener(k, stop, true);
        t.contentEditable = "false"; state.editing = false; setShadow(d, state);
        d.style.overflow = "hidden"; d.style.zIndex = "";
        d.scrollTop = 0;
        const text = t.textContent.replace(/­/g, "").trim();
        if (save && text) {
          if (text !== before) {
            b.edited = true;
            b.tr = text;
            state.dot?.remove();
            d.title = b.text + " (çift tıklayarak düzelt)";
            try { this.onEdit?.(img, b, index, text); } catch (error) { console.error("Manga Çeviri düzenleme kaydı başarısız", error); }
          }
          t.textContent = text;
        } else t.textContent = before;
        const current = this.layers.get(img), l = current?.el === d.parentElement ? current : undefined;
        if (l?.next) { const next = l.next; l.next = null; this.render(l.img, next); }
        // Düzenleme sürerken görüş alanından çıkan sayfanın yazıları açıkta kalmaz.
        else if (l && this.io && !this.visible.has(img)) this.show(l, false);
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
      // Önce kayıt silinir: düzenlenen kutu kaldırılınca "blur" hemen çalışır ve bekleyen çeviriyi yeniden çizmeye kalkardı.
      this.layers.delete(img);
      l.el.remove();
      this.ro?.unobserve(img);
      for (const node of l.ancestors) {
        const n = (this.watched.get(node) || 1) - 1;
        if (n) this.watched.set(node, n);
        else { this.watched.delete(node); this.ro?.unobserve(node); }
      }
      // MutationObserver tek öğeyi bırakamaz; izlenen katman kalmayınca tümü bırakılır.
      if (!this.layers.size) this.mo?.disconnect();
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
      this.mo?.disconnect();
      document.removeEventListener("fullscreenchange", this.onFullscreen);
      window.removeEventListener("resize", this.onWindow);
      window.removeEventListener("scroll", this.onWindow, true);
      window.removeEventListener("transitionend", this.onWindow, true);
      window.visualViewport?.removeEventListener("resize", this.onWindow);
      this.host.remove();
    }
    schedule() {
      if (this.raf) return;
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        if (this.showOriginal || this.peeking) return;
        // Site kök öğeyi silmiş olabilir (ör. içeriği baştan yazan okuyucu).
        this.attach();
        const origin = this.origin();
        const candidates = this.io ? [...this.visible] : [...this.layers.keys()];
        // Önce hepsi ölçülür, sonra hepsi yazılır: sırayla yapılınca her görsel sayfa düzenini yeniden hesaplatıyordu.
        // Ekranın hemen dışına kayan görsel de taşınır; atlanırsa yazıları eski yerinde, başka içeriğin üstünde kalıyordu.
        const work = [];
        for (const img of candidates) {
          const l = this.layers.get(img);
          if (l) work.push([l, img.isConnected ? this.measure(l, origin) : undefined]);
        }
        for (const [l, measured] of work) {
          if (measured === undefined) this.remove(l.img);
          else this.apply(l, measured);
        }
      });
    }
    /** Katman kökünün görünümdeki yeri: <html> konumlandırılmış ve kenar boşluklu olsa da kutular görselle hizalı kalır. */
    origin() {
      if (this.host.style.display === "none") return {left: -window.scrollX, top: -window.scrollY};
      const r = this.host.getBoundingClientRect();
      return {left: r.left, top: r.top};
    }
    position(l) { this.apply(l, this.measure(l)); }
    /** Yalnızca okur: görselin yeri ve kırpılması. Görünmeyen görsel (display: none, visibility: hidden) için null. */
    measure(l, origin = this.origin()) {
      const r = l.img.getBoundingClientRect(), cs = getComputedStyle(l.img);
      if (!(r.width > 0 && r.height > 0) || cs.visibility !== "visible") return null;
      const g = imageGeometry(r, cs, l.img);
      return {g, frame: [g.left - origin.left, g.top - origin.top, g.width, g.height].map((v) => `${v}px`), clip: this.clip(l, g)};
    }
    /** Yalnızca yazar. */
    apply(l, measured) {
      this.show(l, !!measured);
      if (!measured) return;
      const {g, frame, clip} = measured;
      if (frame.join() !== l.lastFrame) {
        l.lastFrame = frame.join();
        [l.el.style.left, l.el.style.top, l.el.style.width, l.el.style.height] = frame;
      }
      if (clip !== l.lastClip) {
        l.lastClip = clip;
        if (clip) l.el.style.setProperty("clip-path", clip, "important");
        else l.el.style.removeProperty("clip-path");
      }
      // Kutular yalnızca görünen çizim alanı değişince yeniden dizilir. Çizim yalnızca kaydıysa (object-fit: contain ve kap
      // genişledi/kısaldı) boyut aynı kalır ama kutular yine taşınır; önceden bu durumda eski yerinde kalıyorlardı.
      const area = {W: g.W, H: g.H, x0: Math.max(0, -g.ox), y0: Math.max(0, -g.oy), x1: Math.min(g.W, g.width - g.ox), y1: Math.min(g.H, g.height - g.oy)};
      const key = [area.x0, area.y0, area.x1, area.y1].map((v) => v.toFixed(1)).join();
      if (g.W !== l.lastW || g.H !== l.lastH || key !== l.lastArea) {
        l.lastW = g.W;
        l.lastH = g.H;
        l.lastArea = key;
        l.lastOffset = "";
        this.layout(l, area);
      }
      const offset = `${g.ox},${g.oy}`;
      if (offset === l.lastOffset) return;
      l.lastOffset = offset;
      l.boxes.forEach((box, i) => {
        if (!box || !l.spans[i]) return;
        l.spans[i].style.left = `${g.ox + box.x}px`;
        l.spans[i].style.top = `${g.oy + box.y}px`;
      });
    }
    layout(l, area) {
      const scale = this.fontScale, lo = Math.max(4, Math.round(4 * scale)), hi = Math.max(lo, Math.round(40 * scale));
      const fonts = l.bubbles.map((b) => {
        const {stack, bundled} = this.fontFor(b);
        const estimated = this.matchTextStyle && b.textStyle ? b.textStyle : DEFAULT_TEXT_STYLE;
        return {stack, style: bundled ? {weight: 400, italic: !bundled.slanted && estimated.italic} : estimated};
      });
      l.boxes = layoutBalloons(l.bubbles.map((b, i) => ({box: b.box, text: b.tr, source: b.text, style: fonts[i].style, font: fonts[i].stack})),
        area, l.others, {lo, hi, readable: Math.max(lo, Math.round(READABLE_PX * scale))});
      l.bubbles.forEach((b, i) => {
        const d = l.spans[i], box = l.boxes[i];
        if (!d) return;
        // Tamamen kırpılmış (object-fit: cover dışında kalan) balon gösterilmez.
        d.style.display = box ? "flex" : "none";
        if (!box) return;
        const {w, h, size} = box, {stack, style} = fonts[i], bg = snap(b.bg);
        d.style.width = `${w}px`;
        d.style.height = `${h}px`;
        d.style.setProperty("padding", `${box.py}px ${box.px}px`, "important");
        d.style.setProperty("font-family", stack, "important");
        d.style.setProperty("font-weight", String(style.weight), "important");
        d.style.setProperty("font-style", style.italic ? "italic" : "normal", "important");
        d.style.setProperty("font-size", `${size}px`, "important");
        const text = d.firstElementChild, state = l.states[i];
        if (!state.editing && text.textContent !== box.text) text.textContent = box.text;
        const ink = this.matchTextColor ? b.inkColors : null;
        const fill = toRGB(ink?.fill) ? ink.fill : b.fg ?? "#111111";
        const outline = toRGB(ink?.outline) ? ink.outline : null;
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
        // Durum "data-" özniteliğinde değil betikte durur: öznitelik okumak her seferinde satır içi stili yeniden yazdırıyordu.
        state.glow = `0 0 ${f}px ${Math.ceil(f / 2)}px ${bg}`;
        setShadow(d, state);
      });
    }
  }

 globalThis.MangaFlowOverlay={OverlayRenderer,HOST_ID,balloonColors,luminance,estimateTextStyle,estimateInkColors,layoutBalloons,imageGeometry,hyphenate};
})();
