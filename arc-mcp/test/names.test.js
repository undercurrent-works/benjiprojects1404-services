// Look-alike names: a token that copies a listed token or Variational's VAR gets a warning, the real ones don't.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { LAUNCHES, launchStatus, nameWarning, plain } from "../src/names.js";
import { TOKENS } from "../src/tokens.js";

const X = "0x" + "ab".repeat(20), Y = "0x" + "cd".repeat(20), DEC = Date.parse("2026-12-30T00:00:00Z"), JAN = Date.parse("2027-01-20T09:00:00Z");
function withAddress(address, fn) { const was = LAUNCHES.VAR.address; LAUNCHES.VAR.address = address; try { return fn(); } finally { LAUNCHES.VAR.address = was; } }

test("names are compared as plain capitals, look-alike letters included", () => {
  for (const s of ["VAR", "var", " $VAR ", "V\u0410R", "VA\u200bR", "ＶＡＲ"]) assert.equal(plain(s), "VAR", s);
});
test("before launch: no address, says when it's due, and a VAR on Arc is warned about", () => {
  assert.match(launchStatus("var", DEC).verdict, /Not out yet.*20 January 2027/);
  assert.equal(launchStatus("USDC"), null);
  for (const [s, n] of [["VAR", ""], ["$VAR", ""], ["V\u0410R", ""], ["XYZ", "Variational"], ["VARIATIONAL", ""]]) assert.match(nameWarning(X, s, n, DEC), /isn't due on Arc until 20 January 2027/, s);
  for (const s of ["LEVAR", "VARIANT", "VARA", "ARGO"]) assert.equal(nameWarning(X, s, "", DEC), null, s);
});
test("launch day without the address yet: unconfirmed, never called real", () => {
  assert.match(launchStatus("VAR", JAN).verdict, /Not confirmed yet/);
  assert.match(nameWarning(X, "VAR", "", JAN), /can't confirm/);
});
test("after launch: the real address passes, every other VAR names the real one", () => withAddress(Y, () => {
  assert.equal(launchStatus("VAR", JAN).official_address, Y);
  assert.equal(nameWarning(Y.toUpperCase().replace("0X", "0x"), "VAR", "Variational", JAN), null);
  assert.ok(nameWarning(X, "VAR", "", JAN).includes(Y));
}));
test("a copy of a listed token names the listed one; the listed one passes", () => {
  assert.ok(nameWarning(X, "usdc").includes(TOKENS.USDC.addr));
  assert.equal(nameWarning(TOKENS.USDC.addr, "USDC"), null);
  assert.equal(nameWarning(X, "HELLO"), null);
});

const enc = (s) => { const h = Buffer.from(s, "utf8").toString("hex"); return "0x" + "20".padStart(64, "0") + (h.length / 2).toString(16).padStart(64, "0") + h.padEnd(Math.ceil(h.length / 64) * 64 || 64, "0"); };
async function check(token, symbol = "VAR", name = "") {
  globalThis.fetch = async (_u, init) => {
    const { method, params } = JSON.parse(init.body); let result = "0x" + "0".repeat(64);
    if (method === "eth_getCode") result = "0x63a9059cbb00";
    if (method === "eth_call") result = { "0x95d89b41": enc(symbol), "0x06fdde03": enc(name), "0x313ce567": "0x" + "12".padStart(64, "0") }[params[0].data] || "0x";
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { headers: { "content-type": "application/json" } });
  };
  const r = await (await worker.fetch(new Request("https://mcp.test/mcp", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "chord_token_check", arguments: { token } } }) }), {}, { waitUntil() {} })).json();
  return r.result;
}
test("chord_token_check: asks about VAR by name, flags a fake by address, and is quiet on an honest token", async () => {
  assert.equal((await check("VAR")).structuredContent.official_address, null);
  const fake = (await check(X, "V\u0410R")).structuredContent;
  assert.equal(fake.clean, false); assert.match(fake.flags[0], /Variational's VAR/);
  assert.equal((await check(X, "HELLO", "Hello")).structuredContent.clean, true);
  assert.equal((await check("nonsense")).isError, true);
});
