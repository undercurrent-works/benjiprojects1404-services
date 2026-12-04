// Reef token logos: a tiny store for token logos on BlockDAG chain 1404, used by the Kitchen and Reef.
//   GET  /logos/1404                 { tokens: { <token>: "<version>" } } for every token with a logo
//   GET  /logo/1404/<token>          the image (PNG or WebP), 404 if none
//   POST /logo/1404/<token>          { image: <base64>, time, signature }            set or replace
//   POST /logo/1404/<token>/remove   { time, signature }                              remove
// A logo can only be set by the wallet that made the token with the Kitchen, the token's owner(), or an admin.
// The wallet signs a plain-text message (no transaction, no gas). Nothing here holds funds or keys.
import { verifyMessage, getAddress } from "ethers";
import { checkImage, setMessage, removeMessage } from "./image.js";

const CHAIN = "1404";
const RPCS = ["https://rpc.community.bdag-us.org", "https://rpc.capedag.com", "https://rpc.bdagexplorer.com", "https://rpc.escrowhubs.io"];
const KITCHENS = ["0xf30f5e4f46acae803815b82cfec5cd8fc77ef394", "0x0e331686ee029efaffc3a5cfda0ee3c7006f8a98"]; // v2, v1
const SEL = { tokensByCreator: "0xdd961859", owner: "0x8da5cb5b" };
const MAX_AGE = 15 * 60; // a signature is good for 15 minutes

const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type" };
const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...CORS, ...extra } });
const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(a || "");
const hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
const fromB64 = (s) => Uint8Array.from(atob(String(s).replace(/^data:[^,]*,/, "")), (c) => c.charCodeAt(0));

async function rpc(method, params) {
  let last;
  for (const url of RPCS) {
    try {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(8000) });
      const j = await r.json();
      if (j.error) throw new Error(j.error.message || "rpc error");
      return j.result;
    } catch (e) { last = e; }
  }
  throw new Error("BlockDAG chain 1404 isn't answering right now (" + (last && last.message) + "). Try again shortly.");
}
const call = (to, data) => rpc("eth_call", [{ to, data }, "latest"]);
const word = (a) => a.toLowerCase().replace(/^0x/, "").padStart(64, "0");

// Why this wallet may set this token's logo, or null.
export async function authority(signer, token, env) {
  const s = signer.toLowerCase(), t = token.toLowerCase();
  const admins = String((env && env.ADMINS) || "").toLowerCase().split(",").map((x) => x.trim()).filter(Boolean);
  if (admins.includes(s)) return "admin";
  for (const k of KITCHENS) {
    const r = await call(k, SEL.tokensByCreator + word(s)).catch(() => null);
    if (r && r.length >= 130) {
      const n = Number(BigInt("0x" + r.slice(66, 130)));
      for (let i = 0; i < n && i < 500; i++) if ("0x" + r.slice(130 + i * 64 + 24, 130 + (i + 1) * 64) === t) return "kitchen creator";
    }
  }
  const o = await call(t, SEL.owner).catch(() => null);
  if (o && o.length === 66 && "0x" + o.slice(26) === s) return "token owner";
  return null;
}

async function index(env) { return (await env.LOGOS.get("index:" + CHAIN, "json")) || {}; }

async function handle(req, env) {
  const url = new URL(req.url);
  const p = url.pathname.replace(/\/+$/, "").split("/").filter(Boolean); // ["logo","1404","0x…"(,"remove")]
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method === "GET" && p.length === 0) return json({ name: "Reef token logos", chain: 1404, list: url.origin + "/logos/1404", image: url.origin + "/logo/1404/<token>", docs: "https://reefdex.fyi/developers/" });
  if (p[1] !== CHAIN) return json({ error: "only chain 1404 for now" }, 404);

  if (req.method === "GET" && p[0] === "logos" && p.length === 2) return json({ chain: 1404, tokens: await index(env) }, 200, { "cache-control": "public, max-age=60" });

  if (p[0] !== "logo" || !isAddr(p[2])) return json({ error: "not found" }, 404);
  const token = p[2].toLowerCase();

  if (req.method === "GET" && p.length === 3) {
    const { value, metadata } = await env.LOGOS.getWithMetadata("logo:" + CHAIN + ":" + token, "arrayBuffer");
    if (!value) return new Response("no logo", { status: 404, headers: { ...CORS, "cache-control": "public, max-age=300" } });
    return new Response(value, { headers: { ...CORS, "content-type": (metadata && metadata.type) || "image/png", "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'", "cache-control": url.searchParams.get("v") ? "public, max-age=31536000, immutable" : "public, max-age=3600" } });
  }

  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  let body;
  try { body = await req.json(); } catch { return json({ error: "send JSON" }, 400); }
  const time = Number(body.time), now = Math.floor(Date.now() / 1000);
  if (!Number.isInteger(time) || Math.abs(now - time) > MAX_AGE) return json({ error: "the signature is too old or the time is wrong; sign again" }, 400);
  const remove = p[3] === "remove" && p.length === 4;
  if (!remove && p.length !== 3) return json({ error: "not found" }, 404);

  let bytes = null, check = null, sha = null;
  if (!remove) {
    try { bytes = fromB64(body.image); } catch { return json({ error: "image must be base64" }, 400); }
    check = checkImage(bytes);
    if (!check.ok) return json({ error: check.error }, 400);
    sha = hex(await crypto.subtle.digest("SHA-256", bytes));
  }
  const message = remove ? removeMessage(CHAIN, token, time) : setMessage(CHAIN, token, sha, time);
  let signer;
  try { signer = verifyMessage(message, body.signature); } catch { return json({ error: "signature doesn't match" }, 400); }
  const why = await authority(signer, token, env);
  if (!why) return json({ error: `${getAddress(signer)} didn't make this token with the Kitchen and isn't its owner, so it can't set its logo` }, 403);

  const idx = await index(env);
  if (remove) {
    await env.LOGOS.delete("logo:" + CHAIN + ":" + token);
    delete idx[token];
    await env.LOGOS.put("index:" + CHAIN, JSON.stringify(idx));
    return json({ ok: true, removed: token, by: getAddress(signer), as: why });
  }
  const v = sha.slice(0, 12);
  await env.LOGOS.put("logo:" + CHAIN + ":" + token, bytes, { metadata: { type: check.type, by: signer.toLowerCase(), at: now, sha } });
  idx[token] = v;
  await env.LOGOS.put("index:" + CHAIN, JSON.stringify(idx));
  return json({ ok: true, token, version: v, url: `${url.origin}/logo/1404/${token}?v=${v}`, by: getAddress(signer), as: why });
}

export default {
  async fetch(req, env) {
    try { return await handle(req, env); }
    catch (e) { return json({ error: (e && e.message) || "something went wrong" }, 500); }
  },
};
