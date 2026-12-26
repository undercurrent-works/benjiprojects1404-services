// A token's logo the way Reef's share picture needs it: 96 colours, then 140 x 140 pixels numbered from 160 (the first
// 160 colours of the picture are its own). See functions/token/draw.js in the Reef site. Pure functions, so they can be
// unit-tested; the WebP decoder is passed in because it's WebAssembly, which only the Worker loads.
export const SIDE = 140, COLOURS = 96, FIRST = 160, BYTES = COLOURS * 3 + SIDE * SIDE;
const BEHIND = [11, 34, 49]; // shows through a transparent logo: the picture's own background

// PNG, 8 bits a channel, not interlaced: what a browser's canvas makes.
export async function decodePng(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.length), idat = [];
  let o = 8, w = 0, h = 0, type = 0, pal = null, alpha = null;
  while (o + 12 <= b.length) {
    const n = v.getUint32(o), t = String.fromCharCode(b[o + 4], b[o + 5], b[o + 6], b[o + 7]), d = b.subarray(o + 8, o + 8 + n);
    if (t === "IHDR") { w = v.getUint32(o + 8); h = v.getUint32(o + 12); type = d[9]; if (d[8] !== 8 || d[12] !== 0) throw new Error("unusual PNG"); }
    else if (t === "PLTE") pal = d; else if (t === "tRNS") alpha = d; else if (t === "IDAT") idat.push(d); else if (t === "IEND") break;
    o += 12 + n;
  }
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (!ch || !w || !h || w > 512 || h > 512 || !idat.length || (type === 3 && !pal)) throw new Error("unusual PNG");
  const raw = new Uint8Array(await new Response(new Blob(idat).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
  const S = w * ch; if (raw.length < h * (S + 1)) throw new Error("short PNG");
  const px = new Uint8Array(S * h), out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (S + 1)], s = y * (S + 1) + 1, r = y * S;
    for (let x = 0; x < S; x++) {
      const a = x >= ch ? px[r + x - ch] : 0, u = y ? px[r + x - S] : 0, c = x >= ch && y ? px[r + x - S - ch] : 0;
      let p = 0;
      if (f === 1) p = a; else if (f === 2) p = u; else if (f === 3) p = (a + u) >> 1;
      else if (f === 4) { const e = a + u - c, pa = Math.abs(e - a), pu = Math.abs(e - u), pc = Math.abs(e - c); p = pa <= pu && pa <= pc ? a : pu <= pc ? u : c; }
      px[r + x] = raw[s + x] + p;
    }
  }
  for (let i = 0, q = 0, d = 0; i < w * h; i++, q += ch, d += 4) {
    if (type === 3) { const k = px[q] * 3; out[d] = pal[k]; out[d + 1] = pal[k + 1]; out[d + 2] = pal[k + 2]; out[d + 3] = alpha && px[q] < alpha.length ? alpha[px[q]] : 255; }
    else if (ch < 3) { out[d] = out[d + 1] = out[d + 2] = px[q]; out[d + 3] = ch === 2 ? px[q + 1] : 255; }
    else { out[d] = px[q]; out[d + 1] = px[q + 1]; out[d + 2] = px[q + 2]; out[d + 3] = ch === 4 ? px[q + 3] : 255; }
  }
  return { data: out, width: w, height: h };
}

// The middle square of the image, shrunk to n x n by averaging, on the picture's background.
export function shrink({ data, width, height }, n = SIDE) {
  const side = Math.min(width, height), x0 = (width - side) >> 1, y0 = (height - side) >> 1, k = side / n, out = new Uint8Array(n * n * 3);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const xa = x0 + Math.floor(x * k), xb = Math.max(xa + 1, x0 + Math.floor((x + 1) * k)), ya = y0 + Math.floor(y * k), yb = Math.max(ya + 1, y0 + Math.floor((y + 1) * k));
    let r = 0, g = 0, b = 0, a = 0, m = 0;
    for (let v = ya; v < yb; v++) for (let u = xa; u < xb; u++, m++) { const i = (v * width + u) * 4, t = data[i + 3]; r += data[i] * t; g += data[i + 1] * t; b += data[i + 2] * t; a += t; }
    const i = (y * n + x) * 3, back = 255 * m - a;
    out[i] = (r + BEHIND[0] * back) / (255 * m); out[i + 1] = (g + BEHIND[1] * back) / (255 * m); out[i + 2] = (b + BEHIND[2] * back) / (255 * m);
  }
  return out;
}

// The best 96 colours by median cut: keep splitting the box of colours that is widest for how much it's used.
export function reduce(rgb, colours = COLOURS) {
  const seen = new Map();
  for (let i = 0; i < rgb.length; i += 3) {
    const k = ((rgb[i] >> 3) << 10) | ((rgb[i + 1] >> 3) << 5) | (rgb[i + 2] >> 3); let e = seen.get(k);
    if (!e) seen.set(k, (e = { n: 0, c: [0, 0, 0], box: 0 }));
    e.n++; e.c[0] += rgb[i]; e.c[1] += rgb[i + 1]; e.c[2] += rgb[i + 2];
  }
  const all = [...seen.values()]; for (const e of all) e.c = e.c.map((v) => v / e.n);
  const weigh = (list) => { // which channel is widest, and how much splitting this box would help
    let ch = 0, wide = -1, n = 0;
    for (let q = 0; q < 3; q++) { let lo = 255, hi = 0; for (const e of list) { if (e.c[q] < lo) lo = e.c[q]; if (e.c[q] > hi) hi = e.c[q]; } if (hi - lo > wide) { wide = hi - lo; ch = q; } }
    for (const e of list) n += e.n;
    return { list, ch, score: list.length > 1 ? wide * wide * Math.sqrt(n) : -1, n };
  };
  const boxes = [weigh(all)];
  while (boxes.length < colours) {
    let at = 0; for (let i = 1; i < boxes.length; i++) if (boxes[i].score > boxes[at].score) at = i;
    const b = boxes[at]; if (b.score <= 0) break;
    b.list.sort((x, y) => x.c[b.ch] - y.c[b.ch]);
    let half = 0, cut = 0; while (cut < b.list.length - 1 && half + b.list[cut].n <= b.n / 2) half += b.list[cut++].n;
    cut = Math.max(1, cut);
    boxes[at] = weigh(b.list.slice(0, cut)); boxes.push(weigh(b.list.slice(cut)));
  }
  const pal = new Uint8Array(colours * 3), px = new Uint8Array(rgb.length / 3);
  boxes.forEach((b, i) => { const m = [0, 0, 0]; for (const e of b.list) { e.box = i; for (let q = 0; q < 3; q++) m[q] += e.c[q] * e.n; } for (let q = 0; q < 3; q++) pal[i * 3 + q] = Math.round(m[q] / b.n); });
  for (let i = 0, j = 0; i < rgb.length; i += 3, j++) px[j] = seen.get(((rgb[i] >> 3) << 10) | ((rgb[i + 1] >> 3) << 5) | (rgb[i + 2] >> 3)).box;
  return { pal, px };
}

export async function cardLogo(bytes, type, decodeWebp) {
  const img = type === "image/png" ? await decodePng(bytes) : await decodeWebp(bytes);
  if (!img || !(img.width > 0) || !(img.height > 0) || img.width > 512 || img.height > 512) throw new Error("couldn't read the logo");
  const { pal, px } = reduce(shrink(img)), out = new Uint8Array(BYTES);
  out.set(pal); for (let i = 0; i < px.length; i++) out[pal.length + i] = FIRST + px[i];
  return out;
}
