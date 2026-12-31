// Chain access for Reef MCP: BlockDAG chain 1404 (community side), Reef's public API and the explorer.
// Everything here only reads. No keys, nothing signed or sent.
import { Interface } from "ethers";

export const CHAIN_ID = 1404;
export const RPCS = ["https://rpc.community.bdag-us.org", "https://rpc.capedag.com", "https://rpc.bdagexplorer.com", "https://rpc.dvdmining.com", "https://rpc.escrowhubs.io"];
export const API = "https://reefdex.fyi/api/v1";
export const EXPLORER = "https://explorer.east.bdag-us.org";
const EXPLORER_API = EXPLORER + "/api/v2";
const UA = { accept: "application/json", "user-agent": "Mozilla/5.0 (compatible; ReefMCP/0.1; +https://reefdex.fyi/mcp/)" };

export const ADDR = {
  WBDAG: "0x62ba5c4f067989a7f6644488c875bea69bfa1fba",
  FACTORY: "0x9603042044b6b1a1637c508f731ba01219142239",
  ROUTER: "0xbd6fba41ab84292163a599510a12d6bf8b7ccc76",
  NODAL: "0xa94718d1c312dc741f2d6eeb27ec037615439662",
  HANDSHAKE: "0xdf55ac60f6436cd06b221b4fd7252990efc5c040", // Handshake v4.1 (offers never hold funds)
  LOCK: "0xd999d2e6efc1d30143e23c3cc736adedff95c2a1", // Reef Lock (ReefLocker)
};
export const KITCHEN_FACTORIES = [
  { addr: "0xf30f5e4f46acae803815b82cfec5cd8fc77ef394", name: "The Kitchen v2" },
  { addr: "0x0e331686ee029efaffc3a5cfda0ee3c7006f8a98", name: "The Kitchen v1" },
];

export const IF = {
  erc20: new Interface(["function balanceOf(address) view returns (uint256)", "function decimals() view returns (uint8)", "function symbol() view returns (string)", "function name() view returns (string)", "function totalSupply() view returns (uint256)", "function owner() view returns (address)"]),
  pair: new Interface(["function token0() view returns (address)", "function token1() view returns (address)", "function getReserves() view returns (uint112, uint112, uint32)", "function totalSupply() view returns (uint256)", "function balanceOf(address) view returns (uint256)"]),
  factory: new Interface(["function getPair(address, address) view returns (address)"]),
  router: new Interface(["function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[])"]),
  nodal: new Interface(["function quoteAll(uint256 amountIn, address[] path) view returns (bytes32[] ids, uint256[] grossOuts, uint256[] fees, uint256[] netOuts)", "function sources(bytes32) view returns (address router, string name, bool active)", "function feeBps() view returns (uint16)", "function paused() view returns (bool)"]),
  hs: new Interface(["function totalOffers() view returns (uint256)", "function feeBps() view returns (uint16)", "function paused() view returns (bool)", "function offerReady(uint256 id) view returns (bool)",
    "function getOffer(uint256 id) view returns (tuple(address maker, address taker, address token, uint256 amountNative, uint256 amountToken, bool makerGivesNative, uint8 status, uint64 createdAt, uint64 expiresAt, uint16 feeBpsAtCreation))"]),
  lock: new Interface(["function locksForOwner(address) view returns (uint256[])", "function getLock(uint256) view returns (tuple(address token, address owner, uint256 amount, uint64 lockedAt, uint64 unlockTime, bool withdrawn))"]),
  kitchen: new Interface(["function isKitchenToken(address) view returns (bool)"]),
};

// ---------- RPC with freshness ranking ----------
// Public 1404 nodes can fall hundreds of blocks behind. Every 30 s, ask each for its height and use the ones within
// MAX_LAG of the highest, highest first.
const MAX_LAG = 20;
let ranked = null, rankedAt = 0;
export async function rpcHeights(timeoutMs = 4000) {
  return Promise.all(RPCS.map(async (url) => {
    const t = Date.now();
    try {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }), signal: AbortSignal.timeout(timeoutMs) });
      const j = await r.json();
      return { url, height: j && j.result ? Number(BigInt(j.result)) : null, ms: Date.now() - t };
    } catch (e) { return { url, height: null, ms: Date.now() - t }; }
  }));
}
async function freshRpcs() {
  if (ranked && Date.now() - rankedAt < 30000) return ranked;
  const hs = await rpcHeights();
  const top = Math.max(...hs.map((x) => x.height ?? -1));
  if (top < 0) return RPCS;
  ranked = hs.filter((x) => x.height !== null && x.height >= top - MAX_LAG).sort((a, b) => b.height - a.height).map((x) => x.url);
  rankedAt = Date.now();
  return ranked;
}

// Batch of JSON-RPC calls; returns results in order (null for any that errored).
export async function batch(calls) {
  if (!calls.length) return [];
  const out = [];
  for (let i = 0; i < calls.length; i += 50) out.push(...(await batchChunk(calls.slice(i, i + 50)))); // the community node takes 50 at most
  return out;
}
// A busy node refuses some reads. That is not an answer (least of all "this contract has no such function"), so ask the next node.
const refused = (e) => !!e && (e.code === 429 || e.code === -32005 || e.code === -32029 || /rate limit|too many requests|request limit/i.test(e.message || ""));
async function batchChunk(calls) {
  let last;
  for (const url of await freshRpcs()) {
    try {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(calls.map((c, id) => ({ jsonrpc: "2.0", id, ...c }))), signal: AbortSignal.timeout(10000) });
      const j = await r.json();
      if (!Array.isArray(j)) throw new Error("bad batch reply");
      if (j.some((x) => x && refused(x.error))) throw new Error("busy, some reads refused");
      const res = []; for (const x of j) res[x.id] = x.error ? null : x.result;
      return res;
    } catch (e) { last = e; }
  }
  throw new Error("BlockDAG chain 1404 isn't answering right now (" + (last?.message || "no RPC reachable") + "). Try chain_status, then again shortly.");
}
export const ethCall = (to, iface, fn, args = []) => ({ method: "eth_call", params: [{ to, data: iface.encodeFunctionData(fn, args) }, "latest"] });
export function decode(iface, fn, hex) {
  if (!hex || hex === "0x") return null;
  try { return iface.decodeFunctionResult(fn, hex); } catch { return null; }
}
export async function one(method, params) { return (await batch([{ method, params }]))[0]; }

// ---------- Reef API (cached at Reef's edge; a short isolate cache on top) ----------
const apiCache = new Map();
export async function api(path, ttlMs = 60000) {
  const c = apiCache.get(path);
  if (c && Date.now() - c.at < ttlMs) return c.v;
  const r = await fetch(API + path, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Reef's data API answered ${r.status}; try again shortly`);
  const v = await r.json();
  apiCache.set(path, { at: Date.now(), v });
  return v;
}
export async function pairs() { return (await api("/pairs")).pairs || []; }

export async function explorer(path) {
  const r = await fetch(EXPLORER_API + path, { headers: UA, signal: AbortSignal.timeout(12000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("explorer HTTP " + r.status);
  return r.json();
}
