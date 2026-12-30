// POST /crescent/swap: prices and transactions for Crescent's Swap page (chordotc.com/crescent/swap/), from 0x's Swap API
// on Arc. 0x does the trade with its own contracts; Crescent never holds anyone's tokens. The visitor signs everything.
//
// Settings on the Worker. Until both are set the swap doesn't exist:
//   ZEROX_API_KEY  secret, from dashboard.0x.org (npx wrangler secret put ZEROX_API_KEY)
//   SWAP_ON        "test" works only on links with ?swap=test; "yes" works for everyone (wrangler.toml)
//
// The fee is always taken in the currency being paid with (USDC or EURC) and goes to the Chord Treasury Safe.

import { TOKENS } from "./tokens.js";
import { ALLOWED_ORIGINS, limited } from "./crescent-ai.js";

export const FEE_BPS = 50; // 0.5%
export const FEE_TO = "0xc3fc2a5d1e7e2f5d597be891e4bc36f117d9d4b6"; // Chord Treasury Safe (2 of 3) on Arc
const CHAIN = 5042;
export const PAY = ["USDC", "EURC"];
// Listed on Chord and with real liquidity in public pools (checked 30 Dec 2026). MXNB, QCAD, KRW1, AUDF and BRLA have too little; 0x has no route for LINK.
export const SWAPPABLE = ["USDC", "EURC", "WETH", "cirBTC", "XAUm", "VIRTUAL", "ARGUS", "ARCUS", "GBPA", "ZARU"];
// 0x's AllowanceHolder: the only contract a visitor is ever asked to approve.
export const HOLDER = "0x0000000000001ff3684f28c67538d4d072c22734";
// The same places as the Chord desk: the US, the UK, mainland China and the embargoed countries.
export const BLOCKED = new Set(["US", "GB", "CN", "CU", "IR", "KP", "SY"]);
const PREVIEW = /^https:\/\/[a-z0-9-]+\.chordotc\.pages\.dev$/; // our own test pages
const FAILED = 424; // not 502: Cloudflare swaps a 502's message for its own error page
const SLIP_MIN = 10, SLIP_MAX = 500;

const isAddr = (a) => typeof a === "string" && /^0x[0-9a-f]{40}$/.test(a);
const digits = (x) => typeof x === "string" && /^[1-9]\d{0,59}$/.test(x);
const okOrigin = (o) => ALLOWED_ORIGINS.includes(o) || PREVIEW.test(o);
const mode = (env) => (env.ZEROX_API_KEY && ["yes", "test"].includes(env.SWAP_ON) ? env.SWAP_ON : "off");

// Does the transaction do what the page says: spend exactly this much of this token, through 0x, and nothing else?
export function txProblem(tx, sell, amount) {
  if (!tx || !isAddr(String(tx.to).toLowerCase()) || !/^0x([0-9a-f]{2})+$/i.test(tx.data || "")) return "no transaction";
  const data = tx.data.toLowerCase();
  let value;
  try { value = BigInt(tx.value ?? 0); } catch { return "bad value"; }
  if (tx.to.toLowerCase() !== HOLDER) return "not 0x's contract";
  if (value !== 0n) return "sends extra USDC"; // USDC is Arc's own coin, so a value would be a second payment
  // exec(address operator, address token, uint256 amount, address target, bytes data)
  if (!data.startsWith("0x2213bc0b") || data.length < 10 + 64 * 5) return "unknown call";
  const w = (i) => data.slice(10 + i * 64, 74 + i * 64);
  if ("0x" + w(1).slice(24) !== sell) return "different token";
  if (BigInt("0x" + w(2)) !== BigInt(amount)) return "different amount";
  return null;
}

export async function crescentSwap(req, env) {
  const origin = req.headers.get("origin") || "", cors = { "access-control-allow-origin": okOrigin(origin) ? origin : ALLOWED_ORIGINS[0],
    "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "86400", vary: "origin" };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...cors } });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  if (!okOrigin(origin)) return json({ error: "not allowed from this site" }, 403);
  const text = await req.text();
  if (text.length > 2000) return json({ error: "request too large" }, 413);
  let b;
  try { b = JSON.parse(text); } catch { return json({ error: "send JSON" }, 400); }
  if (!b || typeof b !== "object") return json({ error: "send JSON" }, 400);
  const state = mode(env), blocked = BLOCKED.has((req.cf && req.cf.country) || "");
  if (b.ask === "status") return json({ state, feeBps: FEE_BPS, tokens: SWAPPABLE, pay: PAY, blocked });
  if (state === "off" || (state === "test" && b.test !== true)) return json({ error: "Swaps are off." }, 404);
  if (blocked) return json({ error: "Crescent Swap isn't available in your region." }, 451);

  const pay = PAY.includes(b.pay) ? b.pay : null, token = SWAPPABLE.includes(b.token) ? b.token : null, firm = b.ask === "quote";
  const taker = String(b.taker || "").toLowerCase();
  if (!["price", "quote"].includes(b.ask) || !pay || !token || pay === token || !["buy", "sell"].includes(b.side)) return json({ error: "bad request" }, 400);
  if (!digits(b.amount)) return json({ error: "Enter an amount." }, 400);
  const slip = Number(b.slippageBps);
  if (!Number.isInteger(slip) || slip < SLIP_MIN || slip > SLIP_MAX) return json({ error: "Slippage must be between 0.1% and 5%." }, 400);
  if (firm && !isAddr(taker)) return json({ error: "Connect a wallet first." }, 400);
  if (limited("s:" + (req.headers.get("cf-connecting-ip") || "?"), 120)) return json({ error: "Too many price checks. Wait a few minutes." }, 429);

  const payAddr = TOKENS[pay].addr.toLowerCase(), tokAddr = TOKENS[token].addr.toLowerCase();
  const sell = b.side === "buy" ? payAddr : tokAddr, buy = b.side === "buy" ? tokAddr : payAddr;
  const ask = async (kind, amount) => {
    const q = new URLSearchParams({ chainId: CHAIN, sellToken: sell, buyToken: buy, sellAmount: amount, slippageBps: slip,
      swapFeeRecipient: FEE_TO, swapFeeBps: FEE_BPS, swapFeeToken: payAddr });
    if (kind === "quote") q.set("taker", taker);
    const r = await fetch(`https://api.0x.org/swap/allowance-holder/${kind}?${q}`, {
      headers: { "0x-api-key": env.ZEROX_API_KEY, "0x-version": "v2" }, signal: AbortSignal.timeout(12000) });
    return { status: r.status, d: await r.json().catch(() => null) };
  };

  // With a firm quote, also price a hundredth of the size: the gap between the two is what the trade itself moves the price.
  const small = BigInt(b.amount) / 100n;
  let main, ref;
  try {
    [main, ref] = await Promise.all([ask(b.ask, b.amount), firm && small > 0n ? ask("price", String(small)).catch(() => null) : null]);
  } catch { return json({ error: "0x didn't answer. Try again in a moment." }, FAILED); }
  const { status, d } = main;
  if (status === 429) return json({ error: "Too many people are asking for prices. Try again in a few seconds." }, 429);
  if (status !== 200 || !d) return json({ error: status === 400 || status === 422 ? "0x can't price this trade. Try another amount." : "0x couldn't answer just now. Try again in a moment." }, FAILED);
  if (!d.liquidityAvailable) return json({ route: false });
  if (!digits(String(d.buyAmount)) || !digits(String(d.minBuyAmount)) || String(d.sellAmount) !== b.amount) return json({ error: "0x gave an answer Crescent can't use. Try again." }, FAILED);

  const fee = (x) => (x && x.amount ? { amount: String(x.amount), token: String(x.token).toLowerCase() } : null);
  const out = { route: true, sell, buy, sellAmount: b.amount, buyAmount: String(d.buyAmount), minBuyAmount: String(d.minBuyAmount), slippageBps: slip,
    fee: fee(d.fees && d.fees.integratorFee), zeroExFee: fee(d.fees && d.fees.zeroExFee) };
  if (!firm) return json(out);

  if (d.issues && d.issues.balance) return json({ ...out, short: true });
  const allow = d.issues && d.issues.allowance;
  if (allow) {
    if (String(allow.spender).toLowerCase() !== HOLDER) return json({ error: "0x asked for an approval Crescent doesn't recognise, so it stopped." }, FAILED);
    return json({ ...out, approve: HOLDER });
  }
  if (txProblem(d.transaction, sell, b.amount)) return json({ error: "The transaction didn't match the trade, so Crescent stopped it." }, FAILED);
  // Price impact in %, or null when it couldn't be measured.
  let impact = null;
  if (ref && ref.status === 200 && ref.d && ref.d.liquidityAvailable && digits(String(ref.d.buyAmount))) {
    const fair = BigInt(ref.d.buyAmount) * BigInt(b.amount) / small;
    impact = Math.max(0, Number((fair - BigInt(out.buyAmount)) * 10000n / fair) / 100);
  }
  return json({ ...out, impact, tx: { to: d.transaction.to, data: d.transaction.data, value: "0x0" } });
}
