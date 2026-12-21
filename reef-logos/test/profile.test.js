import { test } from "node:test";
import assert from "node:assert/strict";
import { Wallet, AbiCoder } from "ethers";
import { cleanProfile, profileMessage, claimMessage, cancelMessage, eligibleFrom, ctoState, shareBps, DAY } from "../src/profile.js";
import worker from "../src/index.js";

test("cleanProfile accepts good input and tidies handles", () => {
  const r = cleanProfile({ description: "  A meme for the reef  ", website: "https://example.com/", x: "@reefdex", telegram: "https://t.me/reefsonar" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.profile, { description: "A meme for the reef", website: "https://example.com", x: "reefdex", telegram: "reefsonar" });
});
test("cleanProfile rejects bad input", () => {
  assert.equal(cleanProfile({ description: "x".repeat(281) }).ok, false);
  assert.equal(cleanProfile({ website: "http://example.com" }).ok, false);
  assert.equal(cleanProfile({ website: "javascript:alert(1)" }).ok, false);
  assert.equal(cleanProfile({ website: "https://user:pw@example.com" }).ok, false);
  assert.equal(cleanProfile({ x: "has space" }).ok, false);
  assert.equal(cleanProfile({ telegram: "abc" }).ok, false);
  assert.equal(cleanProfile({ description: "hi‮evil" }).profile.description, "hievil");
});
test("rules: eligibility, state, share", () => {
  assert.equal(eligibleFrom(null, 0), null);
  assert.equal(eligibleFrom(1000, 0), 1000 + 30 * DAY);
  assert.equal(eligibleFrom(1000, 5000), 5000 + 30 * DAY);
  assert.equal(ctoState(null, 0), null);
  assert.equal(ctoState({ claimedAt: 0 }, 6 * DAY), "pending");
  assert.equal(ctoState({ claimedAt: 0 }, 7 * DAY), "due");
  assert.equal(ctoState({ claimedAt: 0, activeSince: 1 }, 1), "active");
  assert.equal(shareBps(20n, 1100n, 100n), 200);     // 20 of 1,000 counted = 2.00% = 200 bps
  assert.equal(shareBps(1n, 100n, 100n), 0);
});

// ---- end to end with a fake KV, chain and Reef Sonar ----
function kv() { const m = new Map(); return { m,
  async get(k, t) { const v = m.get(k); if (!v) return null; return t === "json" ? JSON.parse(v.value) : v.value; },
  async getWithMetadata(k) { const v = m.get(k); return v ? { value: v.value, metadata: v.metadata } : { value: null, metadata: null }; },
  async put(k, value, o) { m.set(k, { value, metadata: o && o.metadata }); }, async delete(k) { m.delete(k); } }; }
const deployerW = Wallet.createRandom(), creator = Wallet.createRandom(), holder = Wallet.createRandom(), minnow = Wallet.createRandom(), admin = Wallet.createRandom();
const TOKEN = "0x2222222222222222222222222222222222222222", PAIR = "0x3333333333333333333333333333333333333333";
const KITCHEN = "0xf30f5e4f46acae803815b82cfec5cd8fc77ef394";
const E = 10n ** 18n;
const chain = { created: 0, balances: {} };
const enc = (t, v) => AbiCoder.defaultAbiCoder().encode(t, v);
const DEPLOYED = "0x4444444444444444444444444444444444444444";
globalThis.fetch = async (url, init) => {
  if (String(url).includes("/api/v2/addresses/")) return String(url).toLowerCase().endsWith(DEPLOYED)
    ? new Response(JSON.stringify({ creator_address_hash: deployerW.address })) : new Response(JSON.stringify({ creator_address_hash: null }));
  if (String(url).includes("/api/terminal")) return new Response(JSON.stringify({ pools: [{ token: TOKEN, created: chain.created }] }));
  const { params } = JSON.parse(init.body); const { to, data } = params[0]; const arg = "0x" + data.slice(34, 74);
  let r = enc(["uint256"], [0n]);
  if (data.startsWith("0xdd961859")) r = enc(["address[]"], [to === KITCHEN && arg === creator.address.toLowerCase() ? [TOKEN] : []]);
  else if (data.startsWith("0x5819ad16")) r = enc(["bool"], [to === KITCHEN && arg === TOKEN]);
  else if (data.startsWith("0xe6a43905")) r = enc(["address"], [PAIR]);
  else if (data.startsWith("0x18160ddd")) r = enc(["uint256"], [1_000_000n * E]);
  else if (data.startsWith("0x70a08231")) r = enc(["uint256"], [chain.balances[arg] || 0n]);
  else if (data.startsWith("0x8da5cb5b")) r = "0x";
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: r }));
};
const env = { LOGOS: kv(), ADMINS: admin.address };
const now = () => Math.floor(Date.now() / 1000);
const post = async (path, body) => { const r = await worker.fetch(new Request("https://x" + path, { method: "POST", body: JSON.stringify(body) }), env); return [r.status, await r.json()]; };
const get = async (path) => (await worker.fetch(new Request("https://x" + path), env)).json();
const sign = async (w, msg, extra = {}) => ({ time: now(), signature: await w.signMessage(msg), ...extra });

test("community takeover end to end", async () => {
  chain.balances[PAIR.toLowerCase()] = 500_000n * E;                // pool holds half: counted supply is 500,000
  chain.balances[holder.address.toLowerCase()] = 15_000n * E;      // 3%
  chain.balances[minnow.address.toLowerCase()] = 5_000n * E;       // 1%
  const t = now();

  // creator sets a profile; a stranger can't
  const prof = { description: "Cooked on the reef", website: "https://cooked.example", x: "cooked", telegram: "cookedchat" };
  let c = cleanProfile(prof).profile;
  let [s, j] = await post(`/profile/1404/${TOKEN}`, { profile: prof, time: t, signature: await creator.signMessage(profileMessage("1404", TOKEN, c, t)) });
  assert.equal(s, 200, JSON.stringify(j)); assert.equal(j.profile.as, "kitchen creator");
  [s] = await post(`/profile/1404/${TOKEN}`, { profile: prof, time: t, signature: await holder.signMessage(profileMessage("1404", TOKEN, c, t)) });
  assert.equal(s, 403);

  // creator just active: too early to claim
  chain.created = t - 90 * DAY;
  [s, j] = await post(`/cto/1404/${TOKEN}/claim`, await sign(holder, claimMessage("1404", TOKEN, t)));
  assert.equal(s, 400); assert.match(j.error, /can be claimed from/);

  // 31 days of silence
  await env.LOGOS.put(`last:1404:${TOKEN.toLowerCase()}`, String(t - 31 * DAY));
  [s, j] = await post(`/cto/1404/${TOKEN}/claim`, await sign(minnow, claimMessage("1404", TOKEN, t)));
  assert.equal(s, 403); assert.match(j.error, /1.00%/);
  [s, j] = await post(`/cto/1404/${TOKEN}/claim`, await sign(holder, claimMessage("1404", TOKEN, t)));
  assert.equal(s, 200, JSON.stringify(j)); assert.equal(j.takeover.state, "pending");
  [s] = await post(`/cto/1404/${TOKEN}/claim`, await sign(minnow, claimMessage("1404", TOKEN, t)));
  assert.equal(s, 409);

  // pending: claimant can't edit yet
  [s] = await post(`/profile/1404/${TOKEN}`, { profile: prof, time: t, signature: await holder.signMessage(profileMessage("1404", TOKEN, c, t)) });
  assert.equal(s, 403);

  // notice over: takeover starts, claimant manages the profile
  const k = `cto:1404:${TOKEN.toLowerCase()}`, cto = JSON.parse(env.LOGOS.m.get(k).value);
  cto.claimedAt -= 8 * DAY; await env.LOGOS.put(k, JSON.stringify(cto));
  j = await get(`/profile/1404/${TOKEN}`);
  assert.equal(j.takeover.state, "active");
  const prof2 = { ...prof, description: "Community run now" }; c = cleanProfile(prof2).profile;
  [s, j] = await post(`/profile/1404/${TOKEN}`, { profile: prof2, time: t, signature: await holder.signMessage(profileMessage("1404", TOKEN, c, t)) });
  assert.equal(s, 200, JSON.stringify(j)); assert.equal(j.profile.as, "community manager");

  // ReefGuard, 21 Dec 2026: the manager sells down below 2% -> the next change is refused and the takeover ends
  chain.balances[holder.address.toLowerCase()] = 0n;
  [s, j] = await post(`/profile/1404/${TOKEN}`, { profile: prof2, time: t, signature: await holder.signMessage(profileMessage("1404", TOKEN, c, t)) });
  assert.equal(s, 403, JSON.stringify(j));
  j = await get(`/profile/1404/${TOKEN}`);
  assert.equal(j.takeover, null);
  // a real holder can now claim again
  chain.balances[minnow.address.toLowerCase()] = 250_000n * E;   // 50%
  [s, j] = await post(`/cto/1404/${TOKEN}/claim`, await sign(minnow, claimMessage("1404", TOKEN, t)));
  assert.equal(s, 200, JSON.stringify(j));
  chain.balances[minnow.address.toLowerCase()] = 5_000n * E;
  chain.balances[holder.address.toLowerCase()] = 15_000n * E;
  await env.LOGOS.put(`cto:1404:${TOKEN.toLowerCase()}`, JSON.stringify({ ...cto, claimant: holder.address.toLowerCase(), activeSince: t, checkedAt: t }));

  // creator takes it back by signing a cancel
  [s, j] = await post(`/cto/1404/${TOKEN}/cancel`, await sign(creator, cancelMessage("1404", TOKEN, t)));
  assert.equal(s, 200, JSON.stringify(j)); assert.equal(j.as, "kitchen creator");
  j = await get(`/profile/1404/${TOKEN}`);
  assert.equal(j.takeover, null);
  assert.ok(j.claimableFrom > t + 29 * DAY);
  assert.ok(j.log.some((e) => /ended/.test(e.what)));
});

test("a claim lapses if the holding drops during the notice", async () => {
  const T2 = TOKEN.toLowerCase(), t = now();
  await env.LOGOS.put(`cto:1404:${T2}`, JSON.stringify({ claimant: holder.address.toLowerCase(), claimedAt: t - 8 * DAY }));
  chain.balances[holder.address.toLowerCase()] = 1_000n * E; // 0.2%
  const j = await get(`/profile/1404/${TOKEN}`);
  assert.equal(j.takeover, null);
  assert.ok(j.log.some((e) => /lapsed/.test(e.what)));
});

test("the wallet that deployed a token can set its profile, even without owner()", async () => {
  const t = now(), prof = { description: "Deployed by me", website: "", x: "", telegram: "" }, c = cleanProfile(prof).profile;
  let [s, j] = await post(`/profile/1404/${DEPLOYED}`, { profile: prof, time: t, signature: await deployerW.signMessage(profileMessage("1404", DEPLOYED, c, t)) });
  assert.equal(s, 200, JSON.stringify(j)); assert.equal(j.profile.as, "token deployer");
  assert.equal(env.LOGOS.m.get(`deployer:1404:${DEPLOYED}`).value, deployerW.address.toLowerCase()); // cached
  [s] = await post(`/profile/1404/${DEPLOYED}`, { profile: prof, time: t, signature: await stranger2.signMessage(profileMessage("1404", DEPLOYED, c, t)) });
  assert.equal(s, 403);
});
const stranger2 = Wallet.createRandom();
