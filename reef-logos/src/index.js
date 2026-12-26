// Reef token logos and profiles: a tiny store for token logos and profiles on BlockDAG chain 1404, used by the
// Kitchen and Reef.
//   GET  /logos/1404                 { tokens: { <token>: "<version>" } } for every token with a logo
//   GET  /logo/1404/<token>          the image (PNG or WebP), 404 if none
//   GET  /logo/1404/<token>/card     the same logo prepared for Reef's share picture (see card.js), 404 if none
//   POST /logo/1404/<token>          { image: <base64>, time, signature }            set or replace
//   POST /logo/1404/<token>/remove   { time, signature }                              remove
//   GET  /profiles/1404              { tokens: { <token>: <updated> } } for every token with a profile
//   GET  /profile/1404/<token>       { profile, takeover, claimableFrom }
//   POST /profile/1404/<token>       { profile: { description, website, x, telegram }, time, signature }
//   POST /cto/1404/<token>/claim     { time, signature }    community takeover claim (see profile.js for the rules)
//   POST /cto/1404/<token>/cancel    { time, signature }    creator, admin or claimant ends a claim or takeover
// A logo or profile can be set by the wallet that made the token with the Kitchen, the wallet that deployed the
// token contract (from the explorer), the token's owner(), an admin, or the holder managing it after a community
// takeover.
// The wallet signs a plain-text message (no transaction, no gas). Nothing here holds funds or keys.
import { verifyMessage, getAddress } from "ethers";
import { checkImage, setMessage, removeMessage } from "./image.js";
import { cardLogo } from "./card.js";
import { cleanProfile, profileMessage, claimMessage, cancelMessage, eligibleFrom, ctoState, shareBps, MIN_SHARE_BPS, NOTICE_DAYS, DAY } from "./profile.js";

const CHAIN = "1404";
const RPCS = ["https://rpc.community.bdag-us.org", "https://rpc.capedag.com", "https://rpc.bdagexplorer.com", "https://rpc.escrowhubs.io"];
const KITCHENS = ["0xf30f5e4f46acae803815b82cfec5cd8fc77ef394", "0x0e331686ee029efaffc3a5cfda0ee3c7006f8a98"]; // v2, v1
const SEL = { tokensByCreator: "0xdd961859", owner: "0x8da5cb5b", isKitchenToken: "0x5819ad16", balanceOf: "0x70a08231", totalSupply: "0x18160ddd", getPair: "0xe6a43905" };
const REEF_FACTORY = "0x9603042044b6b1a1637c508f731ba01219142239", WBDAG = "0x62ba5c4f067989a7f6644488c875bea69bfa1fba";
const BURN = ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"];
const TERMINAL = "https://data.reefdex.fyi/api/terminal";
const EXPLORERS = ["https://explorer.east.bdag-us.org/api/v2"]; // Blockscout: records who deployed every contract // Reef Sonar: every Reef pool with its creation time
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
  if (env && env.LOGOS) { const d = await deployer(env, t); if (d && d === s) return "token deployer"; }
  const cto = env && env.LOGOS ? await env.LOGOS.get(`cto:${CHAIN}:${t}`, "json") : null;
  if (cto && cto.activeSince && cto.claimant === s) {
    // ReefGuard, 21 Dec 2026: the rules say the claimant manages the profile "if they still hold 2%", so the holding
    // is checked again on every change. Below 2% the takeover ends; if the chain can't be read, the change waits.
    const bps = await holdingBps(t, s).catch(() => null);
    if (bps == null) return null;
    if (bps < MIN_SHARE_BPS) { await endTakeover(env, t, s, bps); return null; }
    return "community manager";
  }
  return null;
}

// The wallet that deployed a token contract, from the explorer (Dec 2026). So a creator whose token has no owner()
// (or renounced it) can still manage its logo and profile, wherever its pool was made. Cached for good once found:
// a contract's deployer never changes.
export async function deployer(env, token) {
  const k = `deployer:${CHAIN}:${token}`, hit = await env.LOGOS.get(k);
  if (hit) return hit;
  for (const api of EXPLORERS) {
    try {
      const r = await fetch(`${api}/addresses/${token}`, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) continue;
      const j = await r.json(), d = String(j.creator_address_hash || "").toLowerCase();
      if (isAddr(d)) { await env.LOGOS.put(k, d); return d; }
    } catch { /* explorer slow: try the next, or report none */ }
  }
  return null;
}

// ---- chain reads for community takeovers ----
const big = (r) => (r && r.length >= 66 ? BigInt(r.slice(0, 66)) : 0n);
async function isKitchenToken(token) {
  for (const k of KITCHENS) { const r = await call(k, SEL.isKitchenToken + word(token)).catch(() => null); if (big(r) === 1n) return true; }
  return false;
}
// Share of the token's counted supply (not the Reef pool or burn addresses) held by `who`, in basis points.
export async function holdingBps(token, who) {
  const pair = await call(REEF_FACTORY, SEL.getPair + word(token) + word(WBDAG)).then((r) => "0x" + r.slice(26)).catch(() => null);
  const bal = (a) => call(token, SEL.balanceOf + word(a)).then(big);
  const [supply, mine, ...ex] = await Promise.all([call(token, SEL.totalSupply).then(big), bal(who), ...[...BURN, ...(pair && !/^0x0+$/.test(pair) ? [pair] : [])].map(bal)]);
  return shareBps(mine, supply, ex.reduce((a, b) => a + b, 0n));
}
async function poolCreated(token) {
  try {
    const j = await (await fetch(TERMINAL, { signal: AbortSignal.timeout(6000) })).json();
    const row = (j.pools || []).find((p) => String(p.token || "").toLowerCase() === token);
    return row && row.created ? Number(row.created) : null;
  } catch { return null; }
}

async function index(env) { return (await env.LOGOS.get("index:" + CHAIN, "json")) || {}; }

// A change by the creator, owner or an admin resets the takeover clock; by the creator or owner it also ends any
// claim or takeover ("the creator is back").
async function creatorActivity(env, token, why, signer) {
  if (why === "community manager") return;
  const now = Math.floor(Date.now() / 1000);
  await env.LOGOS.put(`last:${CHAIN}:${token}`, String(now));
  if (why !== "admin" && (await env.LOGOS.get(`cto:${CHAIN}:${token}`))) {
    await env.LOGOS.delete(`cto:${CHAIN}:${token}`);
    await addLog(env, token, { at: now, by: signer.toLowerCase(), what: "takeover ended: creator is back" });
  }
}
async function addLog(env, token, entry) {
  const k = `log:${CHAIN}:${token}`, log = (await env.LOGOS.get(k, "json")) || [];
  log.unshift(entry); await env.LOGOS.put(k, JSON.stringify(log.slice(0, 50)));
}
async function lastCreatorChange(env, token) {
  const v = await env.LOGOS.get(`last:${CHAIN}:${token}`);
  if (v) return Number(v);
  const { metadata } = await env.LOGOS.getWithMetadata("logo:" + CHAIN + ":" + token);
  return metadata && metadata.at ? metadata.at : 0;
}
async function endTakeover(env, token, claimant, bps) {
  await env.LOGOS.delete(`cto:${CHAIN}:${token}`);
  await addLog(env, token, { at: Math.floor(Date.now() / 1000), by: claimant, what: `takeover ended: holding fell to ${(bps / 100).toFixed(2)}%` });
}
// Reads the claim, finishing it if the notice period is over: the holding is checked again and the takeover
// starts, or the claim lapses. An active takeover is checked again at most once an hour on reads too, so the
// "Community takeover" badge goes once the claimant no longer holds 2% (ReefGuard, 21 Dec 2026).
const RECHECK_SECONDS = 3600;
async function takeover(env, token) {
  const k = `cto:${CHAIN}:${token}`, cto = await env.LOGOS.get(k, "json"), now = Math.floor(Date.now() / 1000);
  if (cto && cto.activeSince) {
    if (now - (cto.checkedAt || cto.activeSince) < RECHECK_SECONDS) return cto;
    const bps = await holdingBps(token, cto.claimant).catch(() => null);
    if (bps == null) return cto; // chain not answering: try again on the next read
    if (bps < MIN_SHARE_BPS) { await endTakeover(env, token, cto.claimant, bps); return null; }
    cto.checkedAt = now; await env.LOGOS.put(k, JSON.stringify(cto));
    return cto;
  }
  if (ctoState(cto, now) !== "due") return cto;
  const bps = await holdingBps(token, cto.claimant).catch(() => null);
  if (bps == null) return cto; // chain not answering: try again on the next read
  if (bps >= MIN_SHARE_BPS) {
    cto.activeSince = now; cto.shareBpsAtStart = bps;
    await env.LOGOS.put(k, JSON.stringify(cto));
    await addLog(env, token, { at: now, by: cto.claimant, what: "takeover started" });
    return cto;
  }
  await env.LOGOS.delete(k);
  await addLog(env, token, { at: now, by: cto.claimant, what: `claim lapsed: holding fell to ${(bps / 100).toFixed(2)}%` });
  return null;
}
function signed(message, signature) { try { return verifyMessage(message, signature).toLowerCase(); } catch { return null; } }

async function handle(req, env) {
  const url = new URL(req.url);
  const p = url.pathname.replace(/\/+$/, "").split("/").filter(Boolean); // ["logo","1404","0x…"(,"remove")]
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method === "GET" && p.length === 0) return json({ name: "Reef token logos", chain: 1404, list: url.origin + "/logos/1404", image: url.origin + "/logo/1404/<token>", docs: "https://reefdex.fyi/developers/" });
  if (p[1] !== CHAIN) return json({ error: "only chain 1404 for now" }, 404);

  if (req.method === "GET" && p[0] === "logos" && p.length === 2) return json({ chain: 1404, tokens: await index(env) }, 200, { "cache-control": "public, max-age=60" });
  if (req.method === "GET" && p[0] === "profiles" && p.length === 2)
    return json({ chain: 1404, tokens: (await env.LOGOS.get("pindex:" + CHAIN, "json")) || {} }, 200, { "cache-control": "public, max-age=60" });
  if ((p[0] === "profile" || p[0] === "cto") && isAddr(p[2])) return profileRoutes(req, env, p, p[2].toLowerCase());

  if (p[0] !== "logo" || !isAddr(p[2])) return json({ error: "not found" }, 404);
  const token = p[2].toLowerCase();

  if (req.method === "GET" && p.length === 3) {
    const { value, metadata } = await env.LOGOS.getWithMetadata("logo:" + CHAIN + ":" + token, "arrayBuffer");
    if (!value) return new Response("no logo", { status: 404, headers: { ...CORS, "cache-control": "public, max-age=300" } });
    return new Response(value, { headers: { ...CORS, "content-type": (metadata && metadata.type) || "image/png", "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'", "cache-control": url.searchParams.get("v") ? "public, max-age=31536000, immutable" : "public, max-age=3600" } });
  }

  if (req.method === "GET" && p.length === 4 && p[3] === "card") return cardRoute(env, token);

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
  if (!why) return json({ error: `${getAddress(signer)} didn't make or deploy this token and isn't its owner, so it can't set its logo. If you deployed it, the explorer may be slow: try again shortly.` }, 403);

  await creatorActivity(env, token, why, signer);
  const idx = await index(env);
  if (remove) {
    await env.LOGOS.delete("logo:" + CHAIN + ":" + token);
    await env.LOGOS.delete("card:" + CHAIN + ":" + token);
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

// The logo for the share picture. Made the first time it's asked for and kept until the logo changes; a logo that can't
// be prepared is remembered too, so it isn't tried on every request.
async function cardRoute(env, token) {
  const none = () => new Response("no logo", { status: 404, headers: { ...CORS, "cache-control": "public, max-age=300" } });
  const give = (b) => (b && b.byteLength ? new Response(b, { headers: { ...CORS, "content-type": "application/octet-stream", "x-content-type-options": "nosniff", "cache-control": "public, max-age=3600" } }) : none());
  const [logo, made] = await Promise.all([`logo:${CHAIN}:${token}`, `card:${CHAIN}:${token}`].map((k) => env.LOGOS.getWithMetadata(k, "arrayBuffer")));
  if (!logo.value) return none();
  const sha = (logo.metadata && logo.metadata.sha) || hex(await crypto.subtle.digest("SHA-256", logo.value));
  if (made.value && made.metadata && made.metadata.sha === sha) return give(made.value);
  let card = new Uint8Array(0);
  try { card = await cardLogo(new Uint8Array(logo.value), (logo.metadata && logo.metadata.type) || "image/png", async (b) => (await import("./webp.js")).decodeWebp(b)); }
  catch (e) { console.log("card logo", token, e && e.message); }
  await env.LOGOS.put(`card:${CHAIN}:${token}`, card, { metadata: { sha } });
  return give(card);
}

async function profileRoutes(req, env, p, token) {
  const now = Math.floor(Date.now() / 1000);
  if (req.method === "GET" && p[0] === "profile" && p.length === 3) {
    const cto = await takeover(env, token); // may finish a claim, so read the rest after it
    const [profile, last, created, log] = await Promise.all([env.LOGOS.get(`profile:${CHAIN}:${token}`, "json"),
      lastCreatorChange(env, token), poolCreated(token), env.LOGOS.get(`log:${CHAIN}:${token}`, "json")]);
    const state = ctoState(cto, now);
    return json({ chain: 1404, token, profile: profile || null,
      takeover: cto ? { state, claimant: getAddress(cto.claimant), claimedAt: cto.claimedAt, activeFrom: cto.activeSince || cto.claimedAt + NOTICE_DAYS * DAY } : null,
      claimableFrom: eligibleFrom(created, last), rules: { inactiveDays: 30, minSharePct: MIN_SHARE_BPS / 100, noticeDays: NOTICE_DAYS },
      log: (log || []).slice(0, 10) }, 200, { "cache-control": "public, max-age=30" });
  }
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  let body;
  try { body = await req.json(); } catch { return json({ error: "send JSON" }, 400); }
  const time = Number(body.time);
  if (!Number.isInteger(time) || Math.abs(now - time) > MAX_AGE) return json({ error: "the signature is too old or the time is wrong; sign again" }, 400);

  if (p[0] === "profile" && p.length === 3) {
    const c = cleanProfile(body.profile);
    if (!c.ok) return json({ error: c.error }, 400);
    const signer = signed(profileMessage(CHAIN, token, c.profile, time), body.signature);
    if (!signer) return json({ error: "signature doesn't match" }, 400);
    await takeover(env, token);
    const why = await authority(signer, token, env);
    if (!why) return json({ error: `${getAddress(signer)} can't set this token's profile: it didn't make or deploy the token, isn't its owner and doesn't manage it after a community takeover. If you deployed it, the explorer may be slow: try again shortly.` }, 403);
    await creatorActivity(env, token, why, signer);
    const stored = { ...c.profile, by: signer, as: why, at: now };
    await env.LOGOS.put(`profile:${CHAIN}:${token}`, JSON.stringify(stored));
    const pidx = (await env.LOGOS.get("pindex:" + CHAIN, "json")) || {};
    pidx[token] = now; await env.LOGOS.put("pindex:" + CHAIN, JSON.stringify(pidx));
    await addLog(env, token, { at: now, by: signer, what: `profile set (${why})` });
    return json({ ok: true, token, profile: stored });
  }

  if (p[0] === "cto" && p.length === 4 && p[3] === "claim") {
    const signer = signed(claimMessage(CHAIN, token, time), body.signature);
    if (!signer) return json({ error: "signature doesn't match" }, 400);
    if (!(await isKitchenToken(token))) return json({ error: "community takeovers are for tokens made with the Kitchen" }, 400);
    const existing = await takeover(env, token);
    if (existing) return json({ error: existing.activeSince ? "this token already has a community manager" : "there's already a takeover claim for this token" }, 409);
    const from = eligibleFrom(await poolCreated(token), await lastCreatorChange(env, token));
    if (!from) return json({ error: "this token needs a Reef pool before it can be claimed" }, 400);
    if (now < from) return json({ error: `the creator was active recently; this token can be claimed from ${new Date(from * 1000).toISOString().slice(0, 10)}` }, 400);
    const bps = await holdingBps(token, signer);
    if (bps < MIN_SHARE_BPS) return json({ error: `${getAddress(signer)} holds ${(bps / 100).toFixed(2)}% of the supply (not counting the Reef pool or burned tokens); ${MIN_SHARE_BPS / 100}% is needed` }, 403);
    const cto = { claimant: signer, claimedAt: now, shareBpsAtClaim: bps };
    await env.LOGOS.put(`cto:${CHAIN}:${token}`, JSON.stringify(cto));
    await addLog(env, token, { at: now, by: signer, what: `takeover claimed (${(bps / 100).toFixed(2)}%)` });
    return json({ ok: true, token, takeover: { state: "pending", claimant: getAddress(signer), claimedAt: now, activeFrom: now + NOTICE_DAYS * DAY } });
  }

  if (p[0] === "cto" && p.length === 4 && p[3] === "cancel") {
    const signer = signed(cancelMessage(CHAIN, token, time), body.signature);
    if (!signer) return json({ error: "signature doesn't match" }, 400);
    const cto = await env.LOGOS.get(`cto:${CHAIN}:${token}`, "json");
    if (!cto) return json({ error: "there's no takeover claim for this token" }, 404);
    const why = signer === cto.claimant ? "claimant" : await authority(signer, token, env);
    if (!why || why === "community manager") return json({ error: `${getAddress(signer)} can't cancel this: only the creator, the token owner, an admin or the claimant can` }, 403);
    await env.LOGOS.delete(`cto:${CHAIN}:${token}`);
    if (why === "kitchen creator" || why === "token owner" || why === "token deployer") await env.LOGOS.put(`last:${CHAIN}:${token}`, String(now));
    await addLog(env, token, { at: now, by: signer, what: `takeover ${cto.activeSince ? "ended" : "claim cancelled"} (${why})` });
    return json({ ok: true, token, cancelledBy: getAddress(signer), as: why });
  }
  return json({ error: "not found" }, 404);
}

export default {
  async fetch(req, env) {
    try { return await handle(req, env); }
    catch (e) { return json({ error: (e && e.message) || "something went wrong" }, 500); }
  },
};
