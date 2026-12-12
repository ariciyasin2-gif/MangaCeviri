import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const context = {};
vm.runInNewContext(readFileSync(new URL('../overlay-renderer.js', import.meta.url), 'utf8'), context);
const {balloonColors} = context.MangaFlowOverlay;

function rgba(width, height, colorAt) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = (y * width + x) * 4, [r, g, b] = colorAt(x, y);
    data[p] = r; data[p + 1] = g; data[p + 2] = b; data[p + 3] = 255;
  }
  return data;
}

test('sakin iki tonlu balon kenarlarından yumuşak CSS gradient çıkarır', () => {
  const width = 128, height = 96;
  const pixels = rgba(width, height, x => { const v = Math.round(238 - x * 18 / (width - 1)); return [v, v, v]; });
  const result = balloonColors(pixels, width, height);
  assert.match(result.background, /^linear-gradient\(90deg, #[\da-f]{6}, #[\da-f]{6}\)$/i);
  assert.ok(result.bg);
});

test('düz veya kenarları karmaşık zeminlerde gradient eklemez', () => {
  const width = 128, height = 96;
  const solid = rgba(width, height, () => [235, 234, 230]);
  assert.equal(balloonColors(solid, width, height).background, undefined);
  const textured = rgba(width, height, (x, y) => ((x + y) % 2 ? [220, 220, 220] : [242, 242, 242]));
  assert.equal(balloonColors(textured, width, height).background, undefined);
});
