import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { decodePng, shrink, reduce, cardLogo, SIDE, COLOURS, FIRST, BYTES } from "../src/card.js";

// A PNG written by hand, using every row filter in turn.
function png(w, h, type, px, extra = []) {
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type], S = w * ch, raw = Buffer.alloc(h * (S + 1));
  for (let y = 0; y < h; y++) {
    const f = y % 5; raw[y * (S + 1)] = f;
    for (let x = 0; x < S; x++) {
      const a = x >= ch ? px[y * S + x - ch] : 0, u = y ? px[(y - 1) * S + x] : 0, c = x >= ch && y ? px[(y - 1) * S + x - ch] : 0;
      const e = a + u - c, pa = Math.abs(e - a), pu = Math.abs(e - u), pc = Math.abs(e - c);
      const p = [0, a, u, (a + u) >> 1, pa <= pu && pa <= pc ? a : pu <= pc ? u : c][f];
      raw[y * (S + 1) + 1 + x] = px[y * S + x] - p;
    }
  }
  const chunk = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length); b.write(t, 4); Buffer.from(d).copy(b, 8); return b; };
  const head = Buffer.alloc(13); head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = type;
  const z = deflateSync(raw), cut = z.length >> 1; // the data in two pieces, as PNGs often have it
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), ...extra.map(([t, d]) => chunk(t, d)), chunk("IDAT", z.subarray(0, cut)), chunk("IDAT", z.subarray(cut)), chunk("IEND", Buffer.alloc(0))]));
}
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16 & 255;

test("PNG: every row filter, RGBA and RGB", async () => {
  for (const [type, ch] of [[6, 4], [2, 3]]) {
    const px = Uint8Array.from({ length: 23 * 17 * ch }, rnd), img = await decodePng(png(23, 17, type, px));
    assert.deepEqual([img.width, img.height], [23, 17]);
    for (let i = 0; i < 23 * 17; i++) for (let q = 0; q < 4; q++) assert.equal(img.data[i * 4 + q], q < ch ? px[i * ch + q] : 255);
  }
});
test("PNG: palette with a see-through colour, and greyscale", async () => {
  const pal = [10, 20, 30, 200, 100, 50], img = await decodePng(png(6, 6, 3, Uint8Array.from({ length: 36 }, (_, i) => i % 2), [["PLTE", pal], ["tRNS", [0]]]));
  assert.deepEqual([...img.data.slice(0, 8)], [10, 20, 30, 0, 200, 100, 50, 255]);
  const g = await decodePng(png(6, 6, 0, Uint8Array.from({ length: 36 }, (_, i) => i * 7)));
  assert.deepEqual([...g.data.slice(4, 8)], [7, 7, 7, 255]);
});
test("PNG: anything unusual is refused, not guessed", async () => {
  const good = png(8, 8, 6, new Uint8Array(256)), deep = good.slice(); deep[24] = 16;
  await assert.rejects(decodePng(deep)); await assert.rejects(decodePng(good.slice(0, 40)));
});
test("shrink: takes the middle square, and a see-through logo shows the picture's background", () => {
  const w = 20, h = 10, data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(x < 5 || x >= 15 ? [255, 0, 0, 255] : [0, 0, 255, 255], (y * w + x) * 4); // red sides, blue middle
  const s = shrink({ data, width: w, height: h }, 5);
  for (let i = 0; i < 25; i++) assert.deepEqual([...s.slice(i * 3, i * 3 + 3)], [0, 0, 255]);
  assert.deepEqual([...shrink({ data: new Uint8Array(16), width: 2, height: 2 }, 1)], [11, 34, 49]);
});
test("reduce: 96 colours are close to the original, and few colours stay exact", () => {
  const n = 140, rgb = new Uint8Array(n * n * 3);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) rgb.set([x * 1.8, y * 1.8, 255 - x], (y * n + x) * 3);
  const { pal, px } = reduce(rgb); let err = 0;
  for (let i = 0; i < px.length; i++) for (let q = 0; q < 3; q++) err += Math.abs(rgb[i * 3 + q] - pal[px[i] * 3 + q]);
  assert.ok(err / rgb.length < 9, "average error " + err / rgb.length);
  const two = reduce(Uint8Array.from({ length: 300 }, (_, i) => (i % 6 < 3 ? 250 : 17)));
  assert.deepEqual([...new Set([...two.px].map((i) => two.pal[i * 3]))].sort((a, b) => a - b), [17, 250]);
});
test("cardLogo: right size, numbered from 160", async () => {
  const b = await cardLogo(png(64, 64, 6, Uint8Array.from({ length: 64 * 64 * 4 }, (_, i) => (i % 4 === 3 ? 255 : (i * 13) & 255))), "image/png");
  assert.equal(b.length, BYTES); assert.equal(BYTES, 288 + 19600);
  assert.ok(b.subarray(COLOURS * 3).every((v) => v >= FIRST && v < FIRST + COLOURS)); assert.equal(SIDE, 140);
});
test("cardLogo: a WebP logo through the same decoder the Worker uses", async () => {
  globalThis.ImageData ||= class { constructor(d, w, h) { this.data = d; this.width = w; this.height = h; } };
  const { default: decode, init } = await import("@jsquash/webp/decode.js");
  await init(await WebAssembly.compile(readFileSync(new URL("../node_modules/@jsquash/webp/codec/dec/webp_dec.wasm", import.meta.url))));
  // 2 x 2 lossless WebP: red, green / blue, white
  const webp = Uint8Array.from(atob(readFileSync(new URL("./tiny.webp.b64", import.meta.url), "utf8").trim()), (c) => c.charCodeAt(0));
  const b = await cardLogo(webp, "image/webp", async (x) => decode(x.buffer.slice(x.byteOffset, x.byteOffset + x.length)));
  const at = (x, y) => { const i = (b[288 + y * SIDE + x] - FIRST) * 3; return [...b.subarray(i, i + 3)]; };
  assert.deepEqual([at(5, 5), at(135, 5), at(5, 135), at(135, 135)], [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]]);
});
