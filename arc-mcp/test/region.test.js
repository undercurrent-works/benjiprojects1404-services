import test from "node:test"; import assert from "node:assert/strict";
import worker from "../src/index.js";
const call = async (country, args) => {
  const req = new Request("https://mcp.test/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "chord_prepare", arguments: args } }) });
  Object.defineProperty(req, "cf", { value: country ? { country } : undefined });
  globalThis.fetch = async () => { throw new Error("no network in test"); };
  return (await (await worker.fetch(req, {})).json());
};
const W = "0x" + "1".repeat(40);
test("blocked country", async () => { const r = await call("US", { action: "fill", wallet: W, id: 1, eligibility_confirmed: true }); assert.match(JSON.stringify(r), /isn't available from the US/); });
test("mainland China is blocked, like on the desk", async () => { const r = await call("CN", { action: "create", wallet: W, eligibility_confirmed: true }); assert.match(JSON.stringify(r), /available from mainland China/); });
test("needs confirmation", async () => { const r = await call("TH", { action: "fill", wallet: W, id: 1 }); assert.match(JSON.stringify(r), /ask the user to confirm/); });
test("confirmed passes the gate", async () => { const r = await call("TH", { action: "fill", wallet: W, id: 1, eligibility_confirmed: true }); assert.doesNotMatch(JSON.stringify(r), /confirm they are not|isn't available from/); });
test("cancel never gated", async () => { const r = await call("GB", { action: "cancel", wallet: W, id: 1 }); assert.doesNotMatch(JSON.stringify(r), /isn't available from|confirm they/); });
