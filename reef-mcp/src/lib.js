// Pure helpers for Reef MCP (no network), so they can be unit-tested.

export const isAddr = (a) => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a.trim());

export function toUnits(s, dec) {
  const str = String(s ?? "").trim();
  if (!/^\d+(\.\d+)?$/.test(str)) throw new Error("amount must be a positive decimal number, e.g. 1000 or 0.5");
  const [i, f = ""] = str.split(".");
  if (f.length > dec) throw new Error(`amount has more than ${dec} decimal places`);
  const v = BigInt(i) * 10n ** BigInt(dec) + BigInt((f + "0".repeat(dec)).slice(0, dec) || "0");
  if (v === 0n) throw new Error("amount must be above zero");
  return v;
}
export function fromUnits(v, dec, maxFrac = 6) {
  const neg = v < 0n; let x = neg ? -v : v;
  const s = x.toString().padStart(dec + 1, "0");
  const i = s.slice(0, s.length - dec) || "0";
  let f = dec ? s.slice(s.length - dec) : "";
  f = f.slice(0, maxFrac).replace(/0+$/, "");
  const iFmt = i.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (neg ? "-" : "") + (f ? `${iFmt}.${f}` : iFmt);
}
export const plain = (v, dec) => fromUnits(v, dec, dec).replace(/,/g, "");
export const num = (v, dec) => Number(plain(v, dec));

// Uniswap-v2 maths with Reef's 0.30% fee (997/1000).
export function amountOut(amountIn, reserveIn, reserveOut) {
  if (amountIn <= 0n || reserveIn <= 0n || reserveOut <= 0n) return 0n;
  const inFee = amountIn * 997n;
  return (inFee * reserveOut) / (reserveIn * 1000n + inFee);
}

// Price impact of a route, excluding the pool fee: 1 - actual / (amountIn × mid price × fee factor).
// hops: [{ reserveIn, reserveOut }] as numbers.
export function priceImpactPct(amountInNum, amountOutNum, hops) {
  let ideal = amountInNum;
  for (const h of hops) ideal = ideal * (h.reserveOut / h.reserveIn) * 0.997;
  if (!(ideal > 0)) return null;
  return Math.max(0, (1 - amountOutNum / ideal) * 100);
}

// How much must go in to move a constant-product pool's price by p (0.01 = 1%), fee included.
// Buying the token with BDAG raises its price: BDAG in = x(√(1+p) − 1) / 0.997.
// Selling the token lowers it: token in = y(1/√(1−p) − 1) / 0.997.
export function depth(reserveBdag, reserveToken, p) {
  const buyBdag = reserveBdag * (Math.sqrt(1 + p) - 1) / 0.997;
  const sellToken = p < 1 ? reserveToken * (1 / Math.sqrt(1 - p) - 1) / 0.997 : Infinity;
  return { buyBdag, sellToken };
}

export const round = (x, d = 4) => (x === null || x === undefined || !isFinite(x) ? x : Number(Number(x).toPrecision(Math.max(1, d + Math.max(0, Math.floor(Math.log10(Math.abs(x) || 1)) + 1)))));
export const fmtNum = (x, maxFrac = 4) => (x === null || x === undefined || !isFinite(x) ? String(x) : x.toLocaleString("en-US", { maximumFractionDigits: maxFrac }));

// Share links. They only fill in the app's form; nothing happens until the person confirms in their wallet.
export const SITES = { reef: "https://reefdex.fyi", nodal: "https://nodaldex.fyi", handshake: "https://handshakeotc.fyi" };
const AMOUNT_RE = /^\d{1,18}(\.\d{1,18})?$/;
export function linkSwap(site, from, to, amount) {
  const q = new URLSearchParams();
  if (from) q.set("from", from); if (to) q.set("to", to);
  if (amount !== undefined && amount !== null && AMOUNT_RE.test(String(amount))) q.set("amount", String(amount));
  return `${SITES[site]}/?${q.toString()}`;
}
export const linkAddLiquidity = (token) => `${SITES.reef}/?add=${token}`;
export const linkPools = () => `${SITES.reef}/#pools`;
export const linkOffer = (id) => `${SITES.handshake}/#c=4.1&offer=${Number(id)}`;
export const linkHandshake = () => `${SITES.handshake}/`;
// A limit order on Reef is a Handshake offer: this is the link Reef's own Limit tab makes. side "buy" gives BDAG, "sell"
// gives the token. Whole-number maths, so the amounts on Handshake are exactly amount and amount x price.
export function limitOrder(side, amount, price, dec) {
  if (side !== "buy" && side !== "sell") throw new Error("side must be buy or sell");
  const token = toUnits(amount, dec), px = toUnits(price, 18), one = 10n ** BigInt(dec);
  // What you pay rounds up and what you get rounds down, by less than a millionth of a millionth of a BDAG.
  const bdag = side === "buy" ? (token * px + one - 1n) / one : (token * px) / one;
  if (bdag <= 0n) throw new Error("that amount and price come to less than Handshake can use");
  return { token, bdag };
}
export const linkLimit = (address, side, tokenText, bdagText) => `${SITES.handshake}/#new&${new URLSearchParams({ t: address, g: side === "buy" ? "bdag" : "token", b: bdagText, a: tokenText })}`;
export const linkLock = (token) => `${SITES.reef}/lock/${token ? "?token=" + token : ""}`;

export const STATUS = ["None", "Open", "Filled", "Cancelled"];

// Typical gas used, for rough cost estimates (BDAG gas is tiny; these are only for "about how much").
export const GAS_UNITS = { swap: 160000, nodal_swap: 220000, add_liquidity: 230000, remove_liquidity: 200000, approve: 50000, create_offer: 180000, fill_offer: 140000, lock: 170000 };
