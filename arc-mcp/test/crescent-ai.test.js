// Crescent's AI helpers: whatever the model says is cleaned and checked before the page sees it.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { cleanParse, plainNumber, limited, tokenFrom, keepAsIs, langFrom } from "../src/crescent-ai.js";

const TODAY = "2026-12-19";
const post = (path, body, origin = "https://chordotc.com", ip = "1.2.3.4") => new Request("https://mcp.chordotc.com" + path,
  { method: "POST", headers: { "content-type": "application/json", origin, "cf-connecting-ip": ip }, body: JSON.stringify(body) });
const fakeAI = (answer, calls = []) => ({ async run(model, input) { calls.push({ model, input }); return typeof answer === "function" ? answer(input) : answer; } });

test("plainNumber keeps plain amounts and strips symbols", () => {
  assert.equal(plainNumber("1,250.00"), "1250");
  assert.equal(plainNumber("$40"), "40");
  assert.equal(plainNumber("40 USDC"), "40");
  assert.equal(plainNumber(12.5), "12.5");
  assert.equal(plainNumber("-5"), "");
  assert.equal(plainNumber("abc"), "");
  assert.equal(plainNumber("007"), "7");
});

test("cleanParse: an invoice is kept, the amount comes from items", () => {
  const r = cleanParse(JSON.stringify({ token: "eurc", amount: "999", invoice: { number: "UW-9", bill_to: "Acme Ltd", due: "2027-01-02",
    items: [{ description: "Logo design", qty: "3", price: "€60" }, { description: "Hosting", qty: "", price: "12.50" }] } }), TODAY, "invoice Acme 3 x 60 EURC logo and 12.50 hosting");
  assert.equal(r.token, "EURC");
  assert.equal(r.amount, "");
  assert.deepEqual(r.invoice.items, [{ description: "Logo design", qty: "3", price: "60" }, { description: "Hosting", qty: "1", price: "12.5" }]);
  assert.equal(r.invoice.due, "2027-01-02");
  assert.deepEqual(r.warnings, []);
});

test("cleanParse: unknown token, bad date and missing prices are flagged, not passed on", () => {
  const r = cleanParse({ token: "DOGE", invoice: { due: "2027-02-30", items: [{ description: "Work", price: "" }] } }, TODAY);
  assert.equal(r.token, "USDC");
  assert.equal(r.invoice.due, "");
  assert.ok(r.warnings.some(w => w.includes("No token named")));
  assert.ok(r.warnings.some(w => w.includes("due date")));
  assert.ok(r.warnings.some(w => w.includes("no price")));
});

test("cleanParse: a simple request, junk around the JSON, at most 20 items, text capped", () => {
  const r = cleanParse('Sure! {"token":"USDC","amount":"25","note":"' + "x".repeat(300) + '"}', TODAY);
  assert.equal(r.amount, "25"); assert.equal(r.note.length, 120); assert.equal(r.invoice, null);
  const many = cleanParse({ token: "USDC", invoice: { items: Array.from({ length: 30 }, (_, i) => ({ description: "i" + i, price: "1" })) } }, TODAY);
  assert.equal(many.invoice.items.length, 20);
  assert.equal(cleanParse("not json at all", TODAY).token, "USDC");
});

test("cleanParse never carries an address or extra fields", () => {
  const r = cleanParse({ token: "USDC", amount: "5", to: "0x1111111111111111111111111111111111111111", evil: "<script>" }, TODAY);
  assert.deepEqual(Object.keys(r).sort(), ["amount", "invoice", "lang", "note", "token", "warnings"]);
});

test("limited: allows max per window then blocks", () => {
  for (let i = 0; i < 3; i++) assert.equal(limited("k", 3, 1000, 10), false);
  assert.equal(limited("k", 3, 1000, 20), true);
  assert.equal(limited("k", 3, 1000, 2000), false);
});

test("POST /crescent/parse uses the model and returns cleaned fields", async () => {
  const calls = [];
  const env = { AI: fakeAI({ response: { token: "USDC", amount: "", invoice: { bill_to: "Craig", items: [{ description: "Website", qty: "1", price: "500" }] } } }, calls) };
  const res = await worker.fetch(post("/crescent/parse", { text: "Invoice Craig 500 dollars for the website", today: TODAY }, undefined, "9.9.9.1"), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), "https://chordotc.com");
  const j = await res.json();
  assert.equal(j.invoice.bill_to, "Craig");
  assert.match(calls[0].input.messages[0].content, /Today is 2026-12-19/);
});

test("POST /crescent/parse refuses other sites and empty text", async () => {
  const env = { AI: fakeAI({ response: "{}" }) };
  assert.equal((await worker.fetch(post("/crescent/parse", { text: "pay me 5" }, "https://evil.example", "9.9.9.2"), env)).status, 403);
  assert.equal((await worker.fetch(post("/crescent/parse", { text: "" }, undefined, "9.9.9.3"), env)).status, 400);
  assert.equal((await worker.fetch(post("/crescent/parse", { text: "pay me 5" }, undefined, "9.9.9.4"), {})).status, 503);
});

test("POST /crescent/translate: one LLM call for the list, acronym-only lines never sent, checks the language", async () => {
  const calls = [];
  const env = { AI: fakeAI(i => { const src = JSON.parse(i.messages[1].content).texts; return { response: { texts: src.map(t => "ES:" + t) } }; }, calls) };
  const res = await worker.fetch(post("/crescent/translate", { to: "es", texts: ["SEO work", "", "2026-12", "SEO", "PC / UI"] }, undefined, "9.9.9.5"), env);
  const j = await res.json();
  assert.deepEqual(j.texts, ["ES:SEO work", "", "2026-12", "SEO", "PC / UI"]);
  assert.equal(calls.length, 1);
  assert.match(calls[0].input.messages[0].content, /Spanish/i);
  assert.match(calls[0].input.messages[0].content, /SEO/);
  assert.equal((await worker.fetch(post("/crescent/translate", { to: "xx", texts: ["a"] }, undefined, "9.9.9.6"), env)).status, 400);
});

test("translate falls back to the translation model when the LLM answer is the wrong shape", async () => {
  const calls = [];
  const env = { AI: { async run(model, input) { calls.push(model); if (input.messages) return { response: { texts: ["only one"] } }; return { translated_text: "T:" + input.text }; } } };
  const res = await worker.fetch(post("/crescent/translate", { to: "th", texts: ["Logo design", "Hosting"] }, undefined, "9.9.9.9"), env);
  assert.deepEqual((await res.json()).texts, ["T:Logo design", "T:Hosting"]);
  assert.ok(calls.includes("@cf/meta/m2m100-1.2b"));
});

test("OPTIONS on /crescent/ answers with Crescent's CORS", async () => {
  const res = await worker.fetch(new Request("https://mcp.chordotc.com/crescent/parse", { method: "OPTIONS", headers: { origin: "https://chordotc.com" } }), {});
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("access-control-allow-methods"), "POST, OPTIONS");
});

test("POST /crescent/parse falls back to plain mode when JSON mode is refused", async () => {
  const calls = [];
  const env = { AI: { async run(model, input) { calls.push(input); if (input.response_format) throw new Error("JSON Mode couldn't be met"); return { response: 'Here: {"token":"USDC","amount":"25","note":"logo"}' }; } } };
  const res = await worker.fetch(post("/crescent/parse", { text: "25 dollars for the logo", today: TODAY }, undefined, "9.9.9.7"), env);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).amount, "25");
  assert.equal(calls.length, 2);
});

test("POST /crescent/parse moves to the next model when one is retired", async () => {
  const models = [];
  const env = { AI: { async run(model, input) { models.push(model); if (models.length === 1) throw new Error("5028: model was deprecated"); return { response: { token: "USDC", amount: "9", invoice: null } }; } } };
  const res = await worker.fetch(post("/crescent/parse", { text: "9 usdc please", today: TODAY }, undefined, "9.9.9.8"), env);
  assert.equal((await res.json()).amount, "9");
  assert.notEqual(models[0], models[1]);
});

test("tokenFrom reads the token from the person's words; the user's words beat the model", () => {
  assert.equal(tokenFrom("3 hours design at 60 EURC an hour"), "EURC");
  assert.equal(tokenFrom("25 dollars for the logo"), "USDC");
  assert.equal(tokenFrom("$40 please"), "USDC");
  assert.equal(tokenFrom("half an ounce of gold for the watch"), "XAUm");
  assert.equal(tokenFrom("0.01 bitcoin"), "cirBTC");
  assert.equal(tokenFrom("200 euros"), "EURC");
  assert.equal(tokenFrom("500 ZARU for rent"), "ZARU");
  assert.equal(tokenFrom("pay me 50"), "");
  assert.equal(tokenFrom("50 dollars or 45 euros"), "");
  assert.equal(cleanParse({ token: "USDC", amount: "60" }, TODAY, "60 EURC").token, "EURC");
  assert.equal(cleanParse({ token: "N/A -> XAUm", amount: "0.5" }, TODAY, "half an ounce for the watch").token, "XAUm");
  assert.equal(cleanParse({ token: "hUSDC", amount: "1" }, TODAY, "1 for the logo").token, "USDC");
  // seen live: "USDC50" with no space, and the model answered EURC
  assert.equal(tokenFrom("invoice ben at undercurrent works USDC50 for pc work"), "USDC");
  assert.equal(tokenFrom("50usdc"), "USDC");
  assert.equal(cleanParse({ token: "EURC", amount: "50" }, TODAY, "invoice ben USDC50 for pc work").token, "USDC");
  assert.equal(cleanParse({ token: "EURC", amount: "50" }, TODAY, "50 for pc work").token, "USDC");
  assert.equal(tokenFrom("2000 rand"), "ZARU");
  assert.equal(tokenFrom("100 canadian dollars"), "QCAD");
  assert.equal(tokenFrom("£30 for the mug"), "GBPA");
  assert.equal(tokenFrom("the bucket wonder"), "");
});

test("cleanParse warns when a simple request has no amount", () => {
  assert.ok(cleanParse({ token: "XAUm", amount: "" }, TODAY, "some gold for the watch").warnings.some(w => w.includes("No amount")));
});

test("cleanParse: an invoice carries no extra note", () => {
  const r = cleanParse({ token: "USDC", note: "Ben", invoice: { bill_to: "Ben, Undercurrent Works", items: [{ description: "PC work", qty: "1", price: "50" }] } }, TODAY, "invoice ben USDC50 for pc work");
  assert.equal(r.note, ""); assert.equal(r.invoice.bill_to, "Ben, Undercurrent Works");
});

test("keepAsIs: acronyms, codes and numbers aren't translated; words are", () => {
  for (const t of ["SEO", "PC / UI", "API-2", "2026-12", "", "#42"]) assert.equal(keepAsIs(t), true, t);
  for (const t of ["SEO work", "Hosting", "Logo design", "Seo"]) assert.equal(keepAsIs(t), false, t);
});

test("langFrom and repeat warning: read from the person's words (seen live: 'in Thai and make this a recurring monthly invoice')", () => {
  const said = "Create an invoice to Ben at Undercurrent Works for Monthly SEO work - payment deadline 2 weeks from today for $1,500 invoice number 1 from SEO Works in Thai and make this a recurring monthly invoice";
  assert.equal(langFrom(said), "th");
  assert.equal(langFrom("invoice in español for Ana"), "es");
  assert.equal(langFrom("invoice for the thaiger team"), "");
  assert.equal(langFrom("spanish or french"), "");
  const r = cleanParse({ token: "USDC", invoice: { items: [{ description: "Monthly SEO work", qty: "1", price: "1500" }] } }, TODAY, said);
  assert.equal(r.lang, "th");
  assert.ok(r.warnings.some(w => w.includes("can't repeat")));
  assert.ok(!cleanParse({ token: "USDC", amount: "5" }, TODAY, "Monthly SEO work 5 usdc").warnings.some(w => w.includes("repeat")));
});

test("tokenFrom: Australian dollars and Brazilian reais", () => {
  assert.equal(tokenFrom("invoice 500 australian dollars for design"), "AUDF");
  assert.equal(tokenFrom("200 AUD"), "AUDF");
  assert.equal(tokenFrom("1000 reais para o site"), "BRLA");
  assert.equal(tokenFrom("300 BRL"), "BRLA");
  assert.equal(tokenFrom("the real deal for 50 dollars"), "USDC");
});
