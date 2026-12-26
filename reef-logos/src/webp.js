// WebP decoder (Google's libwebp as WebAssembly, packaged by jSquash, Apache-2.0). Loaded only when a logo is prepared
// for a share picture, which happens once per logo.
import decode, { init } from "@jsquash/webp/decode.js";
import wasm from "@jsquash/webp/codec/dec/webp_dec.wasm";
globalThis.ImageData ||= class { constructor(data, width, height) { this.data = data; this.width = width; this.height = height; } };
let ready = null;
export async function decodeWebp(bytes) {
  await (ready ||= init(wasm));
  return decode(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
}
