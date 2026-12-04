// Pure checks on an uploaded logo (no network), so they can be unit-tested.
// Only small square-ish PNG or WebP images are accepted. Pages make these in the browser (256 x 256), so anything
// else is either a mistake or someone trying to store something that isn't a logo.

export const MAX_BYTES = 100 * 1024;
export const MAX_SIDE = 512;

export function sniff(bytes) {
  const b = bytes;
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) {
    // PNG: IHDR is the first chunk; width and height are big-endian at 16 and 20.
    if (String.fromCharCode(b[12], b[13], b[14], b[15]) !== "IHDR") return null;
    const w = ((b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19]) >>> 0, h = ((b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23]) >>> 0;
    return { type: "image/png", w, h };
  }
  if (b.length > 30 && String.fromCharCode(b[0], b[1], b[2], b[3]) === "RIFF" && String.fromCharCode(b[8], b[9], b[10], b[11]) === "WEBP") {
    const fmt = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (fmt === "VP8 ") { // lossy: frame header at 20; start code 9d 01 2a at 23; 14-bit sizes at 26 and 28
      if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
      return { type: "image/webp", w: (b[26] | (b[27] << 8)) & 0x3fff, h: (b[28] | (b[29] << 8)) & 0x3fff };
    }
    if (fmt === "VP8L") { // lossless: signature 0x2f at 20, then 14-bit width-1 and height-1
      if (b[20] !== 0x2f) return null;
      const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
      return { type: "image/webp", w: (bits & 0x3fff) + 1, h: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (fmt === "VP8X") { // extended: 24-bit canvas width-1 and height-1 at 24 and 27
      return { type: "image/webp", w: (b[24] | (b[25] << 8) | (b[26] << 16)) + 1, h: (b[27] | (b[28] << 8) | (b[29] << 16)) + 1 };
    }
  }
  return null;
}

// Returns { ok: true, type } or { ok: false, error }.
export function checkImage(bytes) {
  if (!bytes || !bytes.length) return { ok: false, error: "no image" };
  if (bytes.length > MAX_BYTES) return { ok: false, error: `image is ${Math.ceil(bytes.length / 1024)} KB; the limit is ${MAX_BYTES / 1024} KB` };
  const s = sniff(bytes);
  if (!s) return { ok: false, error: "only PNG or WebP images are accepted" };
  if (!s.w || !s.h || s.w > MAX_SIDE || s.h > MAX_SIDE) return { ok: false, error: `image must be at most ${MAX_SIDE} x ${MAX_SIDE} pixels` };
  if (s.w / s.h > 2 || s.h / s.w > 2) return { ok: false, error: "image should be roughly square" };
  return { ok: true, type: s.type, w: s.w, h: s.h };
}

// The exact text the wallet signs. The page builds the same text, so the person sees what they're agreeing to.
export const setMessage = (chain, token, sha, time) => `Set token logo\nChain: ${chain}\nToken: ${token.toLowerCase()}\nImage: ${sha}\nTime: ${time}`;
export const removeMessage = (chain, token, time) => `Remove token logo\nChain: ${chain}\nToken: ${token.toLowerCase()}\nTime: ${time}`;
