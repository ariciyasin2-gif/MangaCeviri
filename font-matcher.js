(function () {
  const MAX_WIDTH = 384, MAX_HEIGHT = 64;
  const SHAPE_HEIGHT = 24;
  let referenceContext;

  const distance = (r, g, b, rgb) => Math.max(Math.abs(r - rgb[0]), Math.abs(g - rgb[1]), Math.abs(b - rgb[2]));
  const parseColor = hex => /^#[0-9a-f]{6}$/i.test(hex || "")
    ? [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)) : null;
  const separation = (a, b) => distance(a[0], a[1], a[2], b);

  function sourceMask({data, width, height}, inkColors) {
    const size = width * height;
    if (width < 32 || height < 10 || width > MAX_WIDTH || height > MAX_HEIGHT || data.length < size * 4) return null;
    const buckets = new Map();
    let opaque = 0;
    for (let p = 0; p < size * 4; p += 4) {
      if (data[p + 3] < 192) continue;
      opaque++;
      const r = data[p], g = data[p + 1], b = data[p + 2];
      const key = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
      const bucket = buckets.get(key) || [0, 0, 0, 0, 0];
      bucket[0] += r; bucket[1] += g; bucket[2] += b; bucket[3]++;
      const i = p / 4, x = i % width;
      if (x === 0 || x === width - 1 || i < width || i >= size - width) bucket[4]++;
      buckets.set(key, bucket);
    }
    if (opaque < size * 0.9) return null;
    const palette = [...buckets.values()].sort((a, b) => b[3] - a[3]);
    const rgb = ([r, g, b, total]) => [r / total, g / total, b / total];
    // Kalın yazı yakın kırpıldığında, zemin satırın içinde azınlıkta kalabilir.
    const border = palette.find(color => color[4] >= (width + height - 2) * 1.2 && color[3] >= size * 0.22);
    const background = border || (palette[0][3] >= size * 0.44 ? palette[0] : null);
    if (!background) return null;
    const bg = rgb(background);
    const outline = parseColor(inkColors?.outline), fill = parseColor(inkColors?.fill);
    const recoverFill = outline && fill && separation(bg, fill) >= 60 && separation(outline, fill) >= 50;
    const accent = palette.find(color => color[3] >= size * 0.009 && separation(rgb(color), bg) >= 60);
    if (!accent && !recoverFill) return null;
    const minContrast = recoverFill ? Math.max(36, separation(bg, fill) * 0.42)
      : Math.max(38, separation(rgb(accent), bg) * 0.44);
    const mask = new Uint8Array(size);
    let ink = 0;
    for (let i = 0; i < size; i++) {
      const p = i * 4, r = data[p], g = data[p + 1], b = data[p + 2];
      if (data[p + 3] < 192 || distance(r, g, b, bg) < minContrast) continue;
      if (recoverFill && distance(r, g, b, fill) > Math.min(distance(r, g, b, outline), distance(r, g, b, bg))) continue;
      mask[i] = 1;
      ink++;
    }
    return ink >= size * 0.013 && ink <= size * 0.67 ? mask : null;
  }

  function bounds(mask, stride, height, left, right) {
    let minX = right, minY = height, maxX = left - 1, maxY = -1;
    for (let y = 0; y < height; y++) {
      const row = y * stride;
      let x = left;
      while (x < right && !mask[row + x]) x++;
      if (x === right) continue;
      if (x < minX) minX = x;
      if (maxY < 0) minY = y;
      maxY = y;
      // Satırın sağından yalnızca bilinen en sağ noktaya kadar bak.
      for (x = right - 1; x > maxX && !mask[row + x]; x--);
      if (x > maxX) maxX = x;
    }
    return maxY >= 0 && {x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1};
  }

  function shape(mask, stride, box, chars) {
    const width = Math.min(144, Math.max(22, chars * 8));
    const size = width * SHAPE_HEIGHT, values = new Float32Array(size), pixels = new Float32Array(size);
    const left = new Uint16Array(width), right = new Uint16Array(width);
    for (let x = 0; x < width; x++) {
      left[x] = box.x + Math.floor((x + 0.25) * box.w / width);
      right[x] = box.x + Math.floor((x + 0.75) * box.w / width);
    }
    for (let y = 0, i = 0; y < SHAPE_HEIGHT; y++) {
      const row1 = (box.y + Math.floor((y + 0.25) * box.h / SHAPE_HEIGHT)) * stride;
      const row2 = (box.y + Math.floor((y + 0.75) * box.h / SHAPE_HEIGHT)) * stride;
      for (let x = 0; x < width; x++, i++) {
        values[i] = (mask[row1 + left[x]] + mask[row1 + right[x]] + mask[row2 + left[x]] + mask[row2 + right[x]]) * 0.25;
      }
    }
    // Küçük hizalama farklarının ve pikselleşmenin etkisini azalt.
    for (let y = 0, i = 0; y < SHAPE_HEIGHT; y++) {
      for (let x = 0; x < width; x++, i++) {
        pixels[i] = values[i] * 0.5
          + ((x > 0 ? values[i - 1] : 0) + (x + 1 < width ? values[i + 1] : 0)
          + (y > 0 ? values[i - width] : 0) + (y + 1 < SHAPE_HEIGHT ? values[i + width] : 0)) * 0.125;
      }
    }
    return {pixels, aspect: box.w / box.h};
  }

  function wordsIn(mask, stride, height, line, words) {
    if (words.length < 2 || words.length > 8) return [];
    const gaps = [], right = line.x + line.w;
    let start = -1;
    for (let x = line.x; x < right; x++) {
      let filled = false;
      for (let y = line.y; y < line.y + line.h && !filled; y++) filled = mask[y * stride + x] !== 0;
      if (!filled && start < 0) start = x;
      if (filled && start >= 0) {
        if (x - start >= Math.max(2, Math.round(line.h * 0.07))) gaps.push({x: x - Math.floor((x - start) / 2), w: x - start});
        start = -1;
      }
    }
    if (gaps.length < words.length - 1) return [];
    const cuts = gaps.sort((a, b) => b.w - a.w).slice(0, words.length - 1).map(gap => gap.x).sort((a, b) => a - b);
    const edges = [line.x, ...cuts, right];
    const boxes = words.map((_, i) => bounds(mask, stride, height, edges[i], edges[i + 1]));
    // Harf aralığıyla karışan kelime sınırlarını tam satır karşılaştırmasına bırak.
    if (boxes.some((box, i) => !box || box.h < line.h * 0.52 || box.w < words[i].length * line.h * 0.18)) return [];
    return boxes.map((box, i) => shape(mask, stride, box, words[i].length));
  }

  function describe(mask, width, height, text) {
    const box = bounds(mask, width, height, 0, width);
    if (!box || box.h < 9 || box.w < box.h * 1.55) return null;
    return {line: shape(mask, width, box, text.length), words: wordsIn(mask, width, height, box, text.split(" "))};
  }

  function reference(text, {family, weight = 400, style = "normal"}) {
    const font = typeof family === "string" ? `"${family.replace(/["\\]/g, "\\$&")}"` : "";
    if (!font || /[\x00-\x1f\x7f]/.test(font)) return null;
    referenceContext ??= new OffscreenCanvas(MAX_WIDTH, MAX_HEIGHT).getContext("2d", {willReadFrequently: true});
    const ctx = referenceContext;
    if (!ctx) return null;
    const setSize = size => { ctx.font = `${style === "italic" ? "italic" : "normal"} ${weight >= 700 ? 700 : 400} ${size}px ${font}`; };
    setSize(44);
    let metrics = ctx.measureText(text);
    const actualWidth = m => m.actualBoundingBoxLeft + m.actualBoundingBoxRight;
    const maxWidth = MAX_WIDTH - 8;
    if (actualWidth(metrics) > maxWidth) {
      setSize(Math.max(10, Math.floor(44 * maxWidth / actualWidth(metrics))));
      metrics = ctx.measureText(text);
    }
    const width = Math.ceil(actualWidth(metrics)) + 8;
    const height = Math.ceil(metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent) + 8;
    if (width > MAX_WIDTH || height > MAX_HEIGHT) return null;
    ctx.clearRect(0, 0, width, height);
    ctx.fillText(text, 4 + metrics.actualBoundingBoxLeft, 4 + metrics.actualBoundingBoxAscent);
    const {data} = ctx.getImageData(0, 0, width, height);
    const mask = new Uint8Array(width * height);
    for (let i = 0; i < mask.length; i++) mask[i] = data[i * 4 + 3] >= 128;
    return describe(mask, width, height, text);
  }

  function similarity(a, b) {
    let overlap = 0, energy = 0;
    for (let i = 0; i < a.pixels.length; i++) {
      const x = a.pixels[i], y = b.pixels[i];
      overlap += x * y;
      energy += x * x + y * y;
    }
    const aspectScore = Math.max(0, 1 - Math.abs(Math.log(a.aspect / b.aspect)));
    return (energy ? 2 * overlap / energy : 0) * 0.9 + aspectScore * 0.1;
  }

  /** OCR satırını yerel font örnekleriyle karşılaştırır. Belirsiz satırda karar vermez. */
  function match(samples, candidates) {
    if (typeof OffscreenCanvas !== "function") return null;
    const usable = samples.slice(0, 3).map(({imageData, text, inkColors}) => {
      const clean = typeof text === "string" ? text.trim().replace(/\s+/g, " ") : "";
      const letters = clean.match(/[a-z]/gi) || [];
      if (letters.length < 5 || clean.length > 56 || new Set(letters.map(c => c.toLowerCase())).size < 3 || !imageData) return null;
      const mask = sourceMask(imageData, inkColors);
      const model = mask && describe(mask, imageData.width, imageData.height, clean);
      return model && {text: clean, model};
    }).filter(Boolean);
    if (!usable.length) return null;
    const scores = new Map();
    const installed = globalThis.MangaFlowFonts?.systemCandidates?.() || [];
    const choices = [...candidates, ...installed.filter(font => !candidates.some(choice => (typeof choice === 'string' ? choice : choice.family) === font.family))];
    for (const choice of choices.slice(0, 12)) {
      const candidate = typeof choice === "string" ? {family: choice} : choice;
      let score = 0;
      for (const {text, model} of usable) {
        const ref = reference(text, candidate);
        if (!ref) continue;
        const whole = similarity(model.line, ref.line);
        const words = model.words.length && model.words.length === ref.words.length
          ? model.words.reduce((sum, word, i) => sum + similarity(word, ref.words[i]), 0) / model.words.length
          : whole;
        score += (whole * 0.5 + words * 0.5) / usable.length;
      }
      scores.set(candidate.family, Math.max(scores.get(candidate.family) || 0, score));
    }
    const [best, alternate] = [...scores].sort((a, b) => b[1] - a[1]);
    return best && best[1] >= 0.79 && best[1] - (alternate?.[1] || 0) >= 0.036 ? best[0] : null;
  }

  globalThis.MangaFlowFontMatcher = {match};
})();
