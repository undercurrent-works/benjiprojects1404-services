// Two small AI helpers for Crescent's page (chordotc.com/crescent/), run on Cloudflare Workers AI (free allowance).
//
//   POST /crescent/parse      { text, today? }            -> invoice fields drawn from one sentence
//   POST /crescent/translate  { texts: [...], to: "es" }  -> the same texts in another language
//
// The AI only suggests. Everything it returns is checked here (token in Crescent's list, plain numbers, at most 20
// items, real dates) and the page shows it in the normal form for the person to check before a link is made.
// It never chooses the address that gets paid: that always comes from the person's own wallet or typing.

import { CRESCENT_SYMS } from "./crescent.js";

// First that works is used: if Cloudflare retires a model (as it did llama-3.1-8b in 2026), the next one takes over.
export const PARSE_MODELS = ["@cf/meta/llama-3.3-70b-instruct-fp8-fast", "@cf/mistralai/mistral-small-3.1-24b-instruct"];
export const PARSE_MODEL = PARSE_MODELS[0];
export const TRANSLATE_MODEL = "@cf/meta/m2m100-1.2b";
export const LANGS = { es: "spanish", pt: "portuguese", fr: "french", de: "german", it: "italian", zh: "chinese", ja: "japanese",
  ko: "korean", th: "thai", vi: "vietnamese", id: "indonesian", tr: "turkish", ar: "arabic", ru: "russian", hi: "hindi" };
export const ALLOWED_ORIGINS = ["https://chordotc.com", "https://www.chordotc.com"];

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const NUM = /^\d+(\.\d{1,18})?$/;
const clean = (s, n) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const realDate = d => DATE.test(d) && new Date(d + "T00:00:00Z").toISOString().slice(0, 10) === d;
// "1,250.00" / "$40" / "40 USDC" -> "1250" / "40"; anything else -> ""
export function plainNumber(v) {
  if (typeof v === "number") v = Number.isFinite(v) && v >= 0 ? String(v) : "";
  let s = String(v ?? "").replace(/[$€£¥,\s]/g, "").replace(/[a-z]+$/i, "");
  if (!NUM.test(s)) return "";
  s = s.replace(/^0+(?=\d)/, "");
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  return s;
}

export const PARSE_SYSTEM = (today) => `You turn one sentence about getting paid into JSON for a crypto payment link or invoice.
Today is ${today}. Reply with JSON only, no other words:
{"token": exactly one of ${JSON.stringify(CRESCENT_SYMS)} or "" (just the symbol), "amount": "number as text" or "", "note": "short note" or "",
 "invoice": null or {"number": "", "from": "", "bill_to": "", "due": "YYYY-MM-DD" or "", "items": [{"description": "", "qty": "1", "price": "number as text"}]}}
Rules: dollars, USD or "usdc" mean USDC; euros or EUR mean EURC; gold means XAUm; bitcoin or BTC means cirBTC; ether or ETH means WETH.
Use an invoice only when the sentence names a client, items, an invoice number or a due date; then put every charge in items and leave amount "".
"price" is the price of ONE unit; "qty" is how many. Work out dates like "in 14 days" or "end of January" from today.
"Invoice X" or "bill X" means bill_to is X (keep their company too, e.g. "Ben, Undercurrent Works"). Each thing charged for is an item, e.g. "50 for pc work" is {"description":"PC work","qty":"1","price":"50"}.
Write amounts in words as numbers: half = 0.5, a quarter = 0.25, two hundred = 200. The note is a few words about what it is for, not the whole sentence.
Never invent a wallet address, a client, or numbers the sentence doesn't give.`;

const str = { type: "string" };
export const PARSE_SCHEMA = { type: "object", properties: { token: { type: "string", enum: [...CRESCENT_SYMS, ""] }, amount: str, note: str,
  invoice: { type: ["object", "null"], properties: { number: str, from: str, bill_to: str, due: str,
    items: { type: "array", items: { type: "object", properties: { description: str, qty: str, price: str }, required: ["description", "price"] } } } } },
  required: ["token", "amount", "invoice"] };

// The token is read from the person's own words by fixed rules first (the model is unreliable at this), then from
// the model's answer if a known symbol appears in it. Ambiguous or nothing -> "".
// A word counts when no letter touches it, so "USDC50" and "50USDC" are read as USDC.
const W = (src) => new RegExp("(?<![a-z])(?:" + src + ")(?![a-z])", "i");
const TOKEN_WORDS = [["XAUm", W("xaum|gold|ounces?|oz")], ["cirBTC", W("cirbtc|bitcoin|btc")], ["WETH", W("weth|eth|ether|ethereum")],
  ["EURC", W("eurc|euros?|eur|€")], ["USDC", W("usdc|usd|dollars?|bucks|\\$")], ["GBPA", W("gbpa|gbp|pounds? sterling|£")],
  ["MXNB", W("mxnb|mxn|mexican pesos?")], ["ZARU", W("zaru|zar|rand")], ["QCAD", W("qcad|cad|canadian dollars?")], ["KRW1", W("krw1|krw|won")], ["AUDF", W("audf|aud|australian dollars?|aussie dollars?")], ["BRLA", W("brla|brl|brazilian reais|brazilian real|reais")]];
export function tokenFrom(text) {
  const t = String(text || "");
  const exact = CRESCENT_SYMS.filter(s => W(s).test(t));
  if (exact.length === 1) return exact[0];
  const hits = [...new Set(TOKEN_WORDS.filter(([, re]) => re.test(t)).map(([s]) => s))];
  if (hits.length === 2 && hits.includes("USDC")) { const o = hits.find(h => h === "QCAD" || h === "AUDF"); if (o) return o; } // "canadian dollars", "australian dollars"
  return hits.length === 1 ? hits[0] : "";
}

// "in Thai", "in Spanish", "Thai invoice"… -> the code of the invoice language the payer will see. "" if none or several.
const LANG_WORDS = { es: "spanish|español|espanol", pt: "portuguese|português|portugues|brazilian", fr: "french|français|francais", de: "german|deutsch",
  zh: "chinese|mandarin|中文", ja: "japanese|日本語", ko: "korean|한국어", th: "thai|ไทย", vi: "vietnamese|tiếng việt", id: "indonesian|bahasa", tr: "turkish|türkçe" };
export function langFrom(text) {
  const t = String(text || "");
  const hits = Object.entries(LANG_WORDS).filter(([, w]) => new RegExp("(?<![a-z])(?:" + w + ")(?![a-z])", "i").test(t)).map(([c]) => c);
  return hits.length === 1 ? hits[0] : "";
}
const RECUR = /\b(recurring|recur|repeat(?:ing|s)?|every (?:month|week|year)|each (?:month|week|year)|subscription)\b/i;

// Takes whatever the model said and keeps only what's valid. Returns { token, amount, note, invoice, warnings }.
export function cleanParse(raw, today, userText = "") {
  let o = raw;
  if (typeof o === "string") { const m = o.match(/\{[\s\S]*\}/); try { o = m ? JSON.parse(m[0]) : {}; } catch { o = {}; } }
  if (!o || typeof o !== "object") o = {};
  const warnings = [];
  const sym = tokenFrom(userText); // the model's guess is ignored: it picked EURC for "USDC50"
  const out = { token: sym, amount: "", note: clean(o.note, 120), invoice: null, warnings };
  const inv = o.invoice && typeof o.invoice === "object" ? o.invoice : null;
  if (inv) {
    const items = (Array.isArray(inv.items) ? inv.items : []).slice(0, 20).map(r => ({
      description: clean(r && r.description, 60), qty: plainNumber(r && r.qty) || "1", price: plainNumber(r && r.price),
    })).filter(r => r.description || r.price);
    if (items.some(r => !r.price || Number(r.price) === 0)) warnings.push("Some items have no price yet; fill them in.");
    if (items.some(r => r.qty.split(".")[1]?.length > 6)) for (const r of items) r.qty = String(+Number(r.qty).toFixed(6));
    let due = clean(inv.due, 10);
    if (due && !realDate(due)) { warnings.push("The due date couldn't be read; set it by hand."); due = ""; }
    else if (due && due < today) warnings.push("The due date is in the past.");
    if (items.length) out.invoice = { number: clean(inv.number, 24), from: clean(inv.from, 80), bill_to: clean(inv.bill_to, 80), due, items };
  }
  if (out.invoice) out.note = "";
  if (!out.invoice) {
    out.amount = plainNumber(o.amount);
    if (!out.amount) warnings.push("No amount found; type it in.");
  }
  if (!out.token) out.warnings.push("No token named; USDC is selected. Change it if needed.");
  if (!out.token) out.token = "USDC";
  // Invoice language and repeat requests come from the person's words by fixed rules, never from the model.
  out.lang = langFrom(userText);
  if (RECUR.test(userText)) warnings.push("Crescent can't repeat an invoice by itself. Make a new one each month.");
  return out;
}

// ---- rate limits (per isolate, best effort): 20 parses and 40 translations per IP per 10 minutes ----
const hits = new Map();
export function limited(key, max, windowMs = 600000, now = Date.now()) {
  const h = (hits.get(key) || []).filter(t => now - t < windowMs);
  if (h.length >= max) { hits.set(key, h); return true; }
  h.push(now); hits.set(key, h);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] > windowMs) hits.delete(k);
  return false;
}

const corsFor = origin => ({ "access-control-allow-origin": ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
  "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type", vary: "origin" });
const json = (body, status, origin, extra = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...corsFor(origin), ...extra } });

export async function crescentAI(req, env, url, ctx) {
  const origin = req.headers.get("origin") || "";
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsFor(origin) });
  if (req.method !== "POST") return json({ error: "POST only" }, 405, origin);
  // Only Crescent's own page (or local testing with no browser origin, e.g. curl) may spend the AI allowance.
  if (origin && !ALLOWED_ORIGINS.includes(origin) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return json({ error: "not allowed from this site" }, 403, origin);
  if (!env.AI) return json({ error: "AI isn't switched on for this server" }, 503, origin);
  const ip = req.headers.get("cf-connecting-ip") || "local";
  let body; try { body = await req.json(); } catch { return json({ error: "send JSON" }, 400, origin); }

  if (url.pathname === "/crescent/parse") {
    if (limited("p:" + ip, 20)) return json({ error: "Too many tries. Wait a few minutes." }, 429, origin);
    const text = clean(body && body.text, 500);
    if (text.length < 3) return json({ error: "Describe the payment in a sentence." }, 400, origin);
    const today = realDate(body.today) ? body.today : new Date().toISOString().slice(0, 10);
    const messages = [{ role: "system", content: PARSE_SYSTEM(today) }, { role: "user", content: text }];
    // JSON mode first (the model must answer in this shape); if Workers AI refuses it, ask again in plain mode and
    // pull the JSON out of the text. Either way cleanParse checks every field.
    let r, why = [];
    const gone = e => /5028|deprecat|not found|no such model|5007/i.test(String(e && e.message || e));
    for (const model of PARSE_MODELS) {
      try { r = await env.AI.run(model, { messages, max_tokens: 700, temperature: 0, response_format: { type: "json_schema", json_schema: PARSE_SCHEMA } }); break; }
      catch (e) { why.push(String(e && e.message || e).slice(0, 100)); if (gone(e)) continue; }
      try { r = await env.AI.run(model, { messages, max_tokens: 700, temperature: 0 }); break; }
      catch (e) { why.push(String(e && e.message || e).slice(0, 100)); }
    }
    if (!r) return json({ error: "The AI step failed. Try again, or fill the form by hand.", detail: why.join(" | ").slice(0, 400) }, 502, origin);
    return json(cleanParse(r && r.response, today, text), 200, origin);
  }

  if (url.pathname === "/crescent/translate") {
    if (limited("t:" + ip, 40)) return json({ error: "Too many tries. Wait a few minutes." }, 429, origin);
    const to = String(body && body.to || "");
    if (!LANGS[to]) return json({ error: "language must be one of " + Object.keys(LANGS).join(", ") }, 400, origin);
    const texts = (Array.isArray(body.texts) ? body.texts : []).slice(0, 22).map(t => clean(t, 120));
    if (!texts.some(Boolean)) return json({ texts: texts }, 200, origin);
    // Same invoice opened again -> answered from Cloudflare's cache, no AI used.
    const key = new Request("https://cache.crescent/translate/v2/" + to + "/" + await sha(JSON.stringify(texts)));
    const cache = typeof caches !== "undefined" ? caches.default : null;
    const hit = cache && await cache.match(key).catch(() => null);
    if (hit) return json(await hit.json(), 200, origin, { "x-cache": "hit" });
    try {
      const out = await translateTexts(env, texts, to);
      const res = { to, texts: out };
      if (cache) { const p = cache.put(key, new Response(JSON.stringify(res), { headers: { "cache-control": "public, max-age=2592000" } })); ctx?.waitUntil ? ctx.waitUntil(p) : await p.catch(() => {}); }
      return json(res, 200, origin);
    } catch { return json({ error: "Translation failed. The invoice is shown in English." }, 502, origin); }
  }
  return json({ error: "not found" }, 404, origin);
}

async function sha(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("");
}

// Invoice lines are short and full of trade words and acronyms ("SEO work", "Hosting"), which a plain translation
// model gets wrong (it turned "SEO" into "sofa"). So the LLM translates the whole list at once, told to keep
// acronyms, names and codes as they are. If that fails or comes back the wrong shape, each line goes through the
// translation model instead, and lines that are only acronyms, codes or numbers are never sent at all.
export const keepAsIs = t => !t || !/\p{L}/u.test(t) || /^[\s\d\p{P}\p{S}]*(?:[A-Z0-9][A-Z0-9&.\/-]{1,9}[\s\d\p{P}\p{S}]*)+$/u.test(t);
export const TRANSLATE_SYSTEM = (lang) => `Translate each line of an invoice from English into ${lang}. They are line items and a short note.
Keep acronyms (SEO, PC, UI, API, NFT), brand and product names, people's and company names, codes and numbers exactly as written.
Use the normal business words a ${lang} invoice would use. Reply with JSON only: {"texts": [...]} with exactly one string per input line, same order.`;
export async function translateTexts(env, texts, to) {
  const idx = texts.map((t, i) => keepAsIs(t) ? -1 : i).filter(i => i >= 0);
  const out = texts.slice();
  if (!idx.length) return out;
  const src = idx.map(i => texts[i]);
  for (const model of PARSE_MODELS) {
    try {
      const r = await env.AI.run(model, { messages: [{ role: "system", content: TRANSLATE_SYSTEM(LANGS[to]) }, { role: "user", content: JSON.stringify({ texts: src }) }],
        max_tokens: 1200, temperature: 0, response_format: { type: "json_schema", json_schema: { type: "object", properties: { texts: { type: "array", items: { type: "string" } } }, required: ["texts"] } } });
      let o = r && r.response; if (typeof o === "string") { const m = o.match(/\{[\s\S]*\}/); o = m ? JSON.parse(m[0]) : null; }
      const got = o && Array.isArray(o.texts) ? o.texts : null;
      if (got && got.length === src.length && got.every(x => typeof x === "string" && x.trim())) { idx.forEach((i, k) => { out[i] = clean(got[k], 200); }); return out; }
    } catch {}
  }
  await Promise.all(idx.map(async i => { try { const r = await env.AI.run(TRANSLATE_MODEL, { text: texts[i], source_lang: "en", target_lang: to }); out[i] = clean(r && r.translated_text, 200) || texts[i]; } catch {} }));
  return out;
}
