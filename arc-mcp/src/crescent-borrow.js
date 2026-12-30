// Crescent Borrow (chordotc.com/crescent/borrow/): borrow USDC against bitcoin (cirBTC) on Arc, through Circle's Borrow Kit
// and Morpho's lending market. NOT OPEN: BORROW_ON is "off", so nothing here lends, signs or forwards anything.
//
//   POST /crescent/borrow                    { ask: "status" }: what the page may do
//   POST /v1/borrowKit/loans/borrow/quote    Circle's two borrow calls, on the same paths as Circle's own service because the
//   POST /v1/borrowKit/loans/borrow          kit builds them itself. Our key is added here: it is what earns our fee.
//
// Circle makes and signs every loan, the visitor's own wallet sends it, and Crescent never holds anything. Paying back, adding
// bitcoin and closing go from the page straight to Circle without a key, so they work even if this Worker is down or off.
//
// Settings on the Worker:
//   BORROW_ON      "off" closed. "test" only wallets in BORROW_TESTERS can borrow. "yes" everyone. "repay" no new loans, but
//                  people with a loan can still manage it on the page.
//   BORROW_TESTERS wallet addresses, separated by commas
//   CIRCLE_BORROW_KEY  secret, from console.circle.com (npx wrangler secret put CIRCLE_BORROW_KEY). The fee and the wallet it
//                  goes to are set once at Circle for that key. Without the key there are no new loans.

import { TOKENS } from "./tokens.js";
import { ALLOWED_ORIGINS, limited } from "./crescent-ai.js";
import { BLOCKED } from "./crescent-swap.js";

export const FEE_BPS = 15; // 0.15% of a new loan, taken once from the USDC paid out. Circle's rule: 90% to us, 10% to Arc.
export const MARKET = "0xc2db905f174e5defcce01d321b09f15f78856a36a21b90cc7e1abbc29225815d"; // cirBTC/USDC on Morpho, sold at 86%
export const MIN = 10, MAX = 5000; // USDC in one loan while this is new
// Circle sizes the bitcoin at a health of 1.2, plus this many basis points. Its own default (300) leaves only a 19% fall before
// bitcoin is sold. Ours is never below 2500, which leaves 33%. 10000 is Circle's most, and leaves 58%.
export const CUSHION_MIN = 2500, CUSHION_MAX = 10000;
const CIRCLE = "https://api.circle.com", ROUTES = { "/v1/borrowKit/loans/borrow/quote": "quote", "/v1/borrowKit/loans/borrow": "borrow" };
const PREVIEW = /^https:\/\/[a-z0-9-]+\.chordotc\.pages\.dev$/; // our own test pages
const FAILED = 424; // not 502: Cloudflare swaps a 502's message for its own error page
const USDC = TOKENS.USDC.addr.toLowerCase();

const isAddr = (a) => typeof a === "string" && /^0x[0-9a-f]{40}$/.test(a);
const okOrigin = (o) => ALLOWED_ORIGINS.includes(o) || PREVIEW.test(o);
const KEY = /^(LIVE|TEST|SAND|SANDBOX)_API_KEY:[^:\s]+:[^:\s]+$/;
export function mode(env) {
  if (env.BORROW_ON === "repay") return "repay";
  return ["yes", "test"].includes(env.BORROW_ON) && KEY.test(env.CIRCLE_BORROW_KEY || "") ? env.BORROW_ON : "off";
}
const testers = (env) => new Set(String(env.BORROW_TESTERS || "").toLowerCase().split(",").map((x) => x.trim()).filter(isAddr));
export const isBorrowPath = (p) => p === "/crescent/borrow" || p in ROUTES;

// The fee Circle reports must be the one we show: ours at most 0.15%, and no surprise from anyone else.
export function feeProblem(fees, amount) {
  if (!Array.isArray(fees)) return "no fee list";
  for (const f of fees) {
    const n = Number(f && f.amount && f.amount.amount);
    if (!Number.isFinite(n) || n < 0) return "unreadable fee";
    if (n === 0) continue;
    if (String(f.amount.tokenAddress).toLowerCase() !== USDC) return "fee in another token";
    if (f.type !== "integrator") return "unknown fee";
    if (n > amount * FEE_BPS / 10000 + 0.000001) return "fee too high";
  }
  return null;
}

export async function crescentBorrow(req, env, url) {
  const origin = req.headers.get("origin") || "", cors = { "access-control-allow-origin": okOrigin(origin) ? origin : ALLOWED_ORIGINS[0],
    "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "86400", vary: "origin" };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...cors } });
  const no = (message, status) => json({ code: status, message, error: message }, status); // Circle's kit reads "message", our page reads "error"
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return no("POST only", 405);
  if (!okOrigin(origin)) return no("not allowed from this site", 403);
  const text = await req.text();
  if (text.length > 2000) return no("request too large", 413);
  let b;
  try { b = JSON.parse(text); } catch { return no("send JSON", 400); }
  if (!b || typeof b !== "object") return no("send JSON", 400);
  const state = mode(env), blocked = BLOCKED.has((req.cf && req.cf.country) || ""), route = ROUTES[url.pathname];
  if (!route) return b.ask === "status" ? json({ state, blocked, feeBps: FEE_BPS, min: MIN, max: MAX, market: MARKET, tester: state === "test" && testers(env).has(String(b.wallet || "").toLowerCase()) }) : no("bad request", 400);

  if (state === "off" || state === "repay") return no("New loans are closed.", 404);
  if (blocked) return no("Crescent Borrow isn't available in your region.", 451);
  const wallet = String(b.walletAddress || "").toLowerCase(), amount = Number(b.amount), cushion = b.slippageBps;
  if (!isAddr(wallet)) return no("Connect a wallet first.", 400);
  if (state === "test" && !testers(env).has(wallet)) return no("New loans are closed.", 404);
  if (b.loanId !== undefined || b.chain !== "ARC" || b.marketId !== MARKET) return no("Crescent only opens bitcoin loans in USDC on Arc.", 400);
  if (typeof b.amount !== "string" || !/^\d{1,7}(\.\d{1,6})?$/.test(b.amount) || amount < MIN || amount > MAX) return no(`Loans are between ${MIN} and ${MAX.toLocaleString("en-US")} USDC for now.`, 400);
  if (!Number.isInteger(cushion) || cushion < CUSHION_MIN || cushion > CUSHION_MAX) return no("That leaves too little room if bitcoin falls.", 400);
  const body = { walletAddress: wallet, chain: "ARC", marketId: MARKET, amount: b.amount, slippageBps: cushion };
  if (route === "borrow") {
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(b.idempotencyKey || "")) return no("bad request", 400);
    body.idempotencyKey = b.idempotencyKey;
  }
  if (limited("b:" + (req.headers.get("cf-connecting-ip") || "?"), 120)) return no("Too many tries. Wait a few minutes.", 429);

  let r, d;
  try {
    r = await fetch(CIRCLE + url.pathname, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + env.CIRCLE_BORROW_KEY },
      body: JSON.stringify(body), signal: AbortSignal.timeout(25000) });
    d = await r.json();
  } catch { return no("Circle didn't answer. Try again in a moment.", FAILED); }
  if (r.status === 401 || r.status === 403) return no("New loans are paused just now. Try again later.", FAILED); // our key, not the visitor
  if (r.status !== 200) return no(String((d && d.message) || "Circle couldn't answer just now.").slice(0, 300), r.status >= 500 ? FAILED : r.status);
  if (!d || !d.data || feeProblem(d.data.fees, amount)) return no("The fee didn't match what Crescent shows, so it stopped.", FAILED);
  return json({ data: d.data });
}
