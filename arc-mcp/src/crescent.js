// Crescent payment links, built and read exactly as chordotc.com/crescent/ does (Dec 2026), so a link an AI agent
// makes here opens as the same page, invoice and all, and a payment check here agrees with the page.
//
// A link: ?to=<address>&t=<symbol>&a=<amount>&tg=<1-99>&b=<block>[&n=note][&inv=..&fr=..&bt=..&due=..&i=..&d=..]
// The payer is asked for a + tg millionths of a token (tg 1-99), so every link's amount is unique and one payment
// can't mark two links of the same price as paid. b = the Arc block the link was made at: only later transfers count.

export const CRESCENT = "https://chordotc.com/crescent/";
// The tokens Crescent's page accepts (its TOKENS list), by the symbol written in links.
export const CRESCENT_SYMS = ["USDC", "EURC", "WETH", "cirBTC", "LINK", "VIRTUAL", "XAUm", "ARGUS", "ARCUS", "GBPA", "MXNB", "QCAD", "ZARU", "KRW1", "AUDF", "BRLA"];

const isAddr = a => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const toUnits = (s, dec) => {
  const str = String(s).trim();
  if (!/^\d+(\.\d+)?$/.test(str)) throw new Error("amounts must be plain positive numbers, like 25 or 12.5");
  const [i, f = ""] = str.split(".");
  if (f.length > dec) throw new Error(`amount has more than ${dec} decimal places`);
  return BigInt(i) * 10n ** BigInt(dec) + BigInt((f + "0".repeat(dec)).slice(0, dec) || "0");
};
export const fromUnits = (v, dec) => { const s = BigInt(v).toString().padStart(dec + 1, "0"); const i = s.slice(0, -dec) || "0", f = s.slice(-dec).replace(/0+$/, ""); return dec ? (f ? `${i}.${f}` : i) : s; };
const symOf = (tokens, t) => CRESCENT_SYMS.find(s => s.toLowerCase() === String(t || "").toLowerCase() && tokens[s]);
const tagUnits = (tag, dec) => BigInt(tag) * 10n ** BigInt(dec - 6);

// Same sum as the page: qty to 6 decimals times price in token units.
export function itemsTotal(items, dec) {
  let t = 0n;
  for (const [, q, p] of items) t += (toUnits(q || "0", 6) * toUnits(p || "0", dec)) / 1000000n;
  return t;
}

// Builds a link. invoice = { number?, from?, bill_to?, due?, items: [{ description, qty?, price }] }.
export function makeLink({ to, token, amount, note, invoice }, tokens, { block, tag, today }) {
  if (!isAddr(to)) throw new Error("to must be a 0x address");
  const sym = symOf(tokens, token); if (!sym) throw new Error("Crescent accepts " + CRESCENT_SYMS.join(", "));
  const { dec } = tokens[sym];
  let items = null;
  if (invoice) {
    const rows = Array.isArray(invoice.items) ? invoice.items : [];
    if (!rows.length || rows.length > 20) throw new Error("an invoice needs 1 to 20 items");
    items = rows.map(r => [String(r.description || "").trim().slice(0, 80), String(r.qty ?? "1").trim() || "1", String(r.price ?? "").trim()]);
    if (items.some(([d, , p]) => !d || !p)) throw new Error("every invoice item needs a description and a price");
    items.forEach(([, q, p]) => { toUnits(q, 6); toUnits(p, dec); });
    if (invoice.due && !DATE.test(invoice.due)) throw new Error("due must be a date like 2027-01-31");
  }
  const base = items ? itemsTotal(items, dec) : toUnits(amount, dec);
  if (amount != null && items && toUnits(amount, dec) !== base) throw new Error(`amount ${amount} doesn't match the items' total ${fromUnits(base, dec)}`);
  if (base <= 0n) throw new Error("amount must be above zero");
  const q = new URLSearchParams({ to, t: sym, a: fromUnits(base, dec), tg: String(tag), b: String(block) });
  if (note) q.set("n", String(note).slice(0, 120));
  if (items) {
    q.set("inv", String(invoice.number || "1").slice(0, 24));
    if (invoice.from) q.set("fr", String(invoice.from).slice(0, 80));
    if (invoice.bill_to) q.set("bt", String(invoice.bill_to).slice(0, 80));
    if (invoice.due) q.set("due", invoice.due);
    q.set("i", Buffer.from(JSON.stringify(items), "utf8").toString("base64url"));
    q.set("d", today);
  }
  const asked = base + tagUnits(tag, dec);
  return { link: CRESCENT + "?" + q.toString(), token: sym, amount: fromUnits(base, dec), amount_to_pay: fromUnits(asked, dec), from_block: block,
    ...(items ? { invoice: { number: q.get("inv"), due: invoice.due || null, items: items.length } } : {}) };
}

// Reads a Crescent link back: what it asks, to whom, from which block.
export function parseLink(link, tokens) {
  let u; try { u = new URL(link); } catch { throw new Error("not a link: " + String(link).slice(0, 80)); }
  if (u.hostname !== "chordotc.com" || !u.pathname.startsWith("/crescent")) throw new Error("not a Crescent link (chordotc.com/crescent/)");
  const q = u.searchParams, to = q.get("to"), sym = symOf(tokens, q.get("t"));
  if (!isAddr(to) || !sym) throw new Error("this Crescent link is broken or incomplete");
  const { dec } = tokens[sym], base = toUnits(q.get("a") || "0", dec), tg = q.get("tg") ? Number(q.get("tg")) : 0;
  if (!(base > 0n) || !(Number.isInteger(tg) && tg >= 0 && tg <= 99)) throw new Error("this Crescent link is broken or incomplete");
  return { to: to.toLowerCase(), token: sym, addr: tokens[sym].addr, dec, asked: base + tagUnits(tg, dec), base, block: Number(q.get("b") || 0),
    invoice: q.get("inv") ? { number: q.get("inv").slice(0, 24), bill_to: (q.get("bt") || "").slice(0, 80) || null, due: DATE.test(q.get("due") || "") ? q.get("due") : null } : null,
    note: (q.get("n") || "").slice(0, 120) || null };
}

// One link against the recipient's transfers of that token (explorer rows, newest first).
// Paid = a transfer of exactly the asked amount at or after the link's block. Anything else that arrived since is
// listed, so a part payment, an overpayment or a payment without the tag can be spotted and settled by hand.
export function matchLink(L, rows, explorer, today = new Date().toISOString().slice(0, 10)) {
  const since = rows.filter(r => r.to?.hash?.toLowerCase() === L.to && r.token?.address_hash?.toLowerCase() === L.addr && Number(r.block_number) >= L.block);
  const hit = since.filter(r => BigInt(r.total?.value || "0") === L.asked).pop(); // the earliest exact match
  const out = { token: L.token, amount_to_pay: fromUnits(L.asked, L.dec), ...(L.invoice ? { invoice: L.invoice.number, bill_to: L.invoice.bill_to, due: L.invoice.due } : {}) };
  if (hit) return { ...out, status: "paid", tx: `${explorer}/tx/${hit.transaction_hash}`, from: hit.from?.hash, at: hit.timestamp };
  const near = since.map(r => BigInt(r.total?.value || "0")).filter(v => v > 0n && v * 2n >= L.base && v <= L.base * 2n);
  return { ...out, status: L.invoice?.due && L.invoice.due < today ? "overdue" : "unpaid",
    ...(near.length ? { other_payments_since: near.slice(0, 5).map(v => ({ amount: fromUnits(v, L.dec), looks_like: v < L.base ? "part payment" : v > L.asked ? "overpayment" : "payment without the link's tag" })) } : {}) };
}
