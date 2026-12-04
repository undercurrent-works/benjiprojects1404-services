import { test } from "node:test";
import assert from "node:assert/strict";
import { Wallet, AbiCoder } from "ethers";
import { sniff, checkImage, setMessage } from "../src/image.js";
import worker from "../src/index.js";

// 1x1 PNG and a tiny lossless WebP header (2x3)
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
function webpLossless(w, h) {
  const b = new Uint8Array(40); b.set([82, 73, 70, 70], 0); b.set([87, 69, 66, 80], 8); b.set([86, 80, 56, 76], 12); b[20] = 0x2f;
  const bits = (w - 1) | ((h - 1) << 14); b[21] = bits & 255; b[22] = (bits >> 8) & 255; b[23] = (bits >> 16) & 255; b[24] = (bits >> 24) & 255; return b;
}

test("sniff and check", () => {
  assert.deepEqual(sniff(PNG), { type: "image/png", w: 1, h: 1 });
  assert.deepEqual(sniff(webpLossless(256, 256)), { type: "image/webp", w: 256, h: 256 });
  assert.equal(checkImage(webpLossless(600, 600)).ok, false);
  assert.equal(checkImage(webpLossless(256, 100)).ok, false);
  assert.equal(checkImage(new TextEncoder().encode("<svg onload=alert(1)>")).ok, false);
  assert.equal(checkImage(new Uint8Array(200 * 1024)).ok, false);
});

// Fake KV + chain
function kv() { const m = new Map(); return { m,
  async get(k, t) { const v = m.get(k); if (!v) return null; return t === "json" ? JSON.parse(v.value) : v.value; },
  async getWithMetadata(k) { const v = m.get(k); return v ? { value: v.value, metadata: v.metadata } : { value: null, metadata: null }; },
  async put(k, value, o) { m.set(k, { value, metadata: o && o.metadata }); }, async delete(k) { m.delete(k); } }; }
const creator = Wallet.createRandom(), stranger = Wallet.createRandom();
const TOKEN = "0x1111111111111111111111111111111111111111";
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const { method, params } = JSON.parse(init.body);
  if (method !== "eth_call") throw new Error("unexpected");
  const { to, data } = params[0];
  let result = "0x";
  if (data.startsWith("0xdd961859")) {
    const who = "0x" + data.slice(34);
    const list = to === "0xf30f5e4f46acae803815b82cfec5cd8fc77ef394" && who === creator.address.toLowerCase() ? [TOKEN] : [];
    result = AbiCoder.defaultAbiCoder().encode(["address[]"], [list]);
  }
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
};
const sha = async (b) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join("");
const post = (path, body, env) => worker.fetch(new Request("https://logos.test" + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), env);

test("creator can set, stranger can't, image served, remove works", async () => {
  const env = { LOGOS: kv() };
  const img = webpLossless(256, 256), time = Math.floor(Date.now() / 1000), h = await sha(img);
  const b64 = Buffer.from(img).toString("base64");
  let r = await post(`/logo/1404/${TOKEN}`, { image: b64, time, signature: await stranger.signMessage(setMessage("1404", TOKEN, h, time)) }, env);
  assert.equal(r.status, 403);
  r = await post(`/logo/1404/${TOKEN}`, { image: b64, time, signature: await creator.signMessage(setMessage("1404", TOKEN, "00".repeat(32), time)) }, env);
  assert.equal(r.status, 403, "a signature over a different image recovers a different signer");
  r = await post(`/logo/1404/${TOKEN}`, { image: b64, time: time - 3600, signature: await creator.signMessage(setMessage("1404", TOKEN, h, time - 3600)) }, env);
  assert.equal(r.status, 400);
  r = await post(`/logo/1404/${TOKEN}`, { image: b64, time, signature: await creator.signMessage(setMessage("1404", TOKEN, h, time)) }, env);
  const j = await r.json(); assert.equal(r.status, 200, JSON.stringify(j)); assert.equal(j.as, "kitchen creator");
  const g = await worker.fetch(new Request(`https://logos.test/logo/1404/${TOKEN}`), env);
  assert.equal(g.status, 200); assert.equal(g.headers.get("content-type"), "image/webp"); assert.equal(g.headers.get("x-content-type-options"), "nosniff");
  const list = await (await worker.fetch(new Request("https://logos.test/logos/1404"), env)).json();
  assert.equal(list.tokens[TOKEN], h.slice(0, 12));
  const { removeMessage } = await import("../src/image.js");
  r = await post(`/logo/1404/${TOKEN}/remove`, { time, signature: await creator.signMessage(removeMessage("1404", TOKEN, time)) }, env);
  assert.equal(r.status, 200);
  assert.equal((await worker.fetch(new Request(`https://logos.test/logo/1404/${TOKEN}`), env)).status, 404);
});
