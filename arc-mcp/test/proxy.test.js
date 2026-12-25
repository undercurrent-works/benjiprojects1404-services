// Finding a token's real code. The WETH bytecode is the real one on Arc (read 25 Dec 2026); it looks its implementation
// up in a factory. Circle's EURC and cirBTC keep theirs in OpenZeppelin's older slot, which the check once missed.
import test from "node:test";
import assert from "node:assert/strict";
import { findCode, proxyOf, scan, SLOTS } from "../src/proxy.js";

const T = "0x" + "a1".repeat(20), IMPL = "0x" + "b2".repeat(20), BEACON = "0x" + "c3".repeat(20);
const word = a => "0x" + a.slice(2).padStart(64, "0"), ZERO = "0x" + "0".repeat(64);
const TOKEN_CODE = "0x63a9059cbb6340c10f196100f400";   // transfer, mint, and 0xf4 only as data (not an instruction)
const FORWARDER = "0x60806040f400";                    // hands every call to other code, no transfer of its own
const WETH = "0x608060405260043610610285575f3560e01c806317b022fc1461008057635c60da1b03610285573461007c575f7ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffc36011261007c57602061005e610188565b73ffffffffffffffffffffffffffffffffffffffff60405191168152f35b5f80fd5b3461007c575f7ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffc36011261007c5773ffffffffffffffffffffffffffffffffffffffff7f000000000000000000000000431871229103b780868f8c6bb820cd16ecf942bc1660805260206080f35b90601f7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe0910116810190811067ffffffffffffffff82111761012f57604052565b7f4e487b71000000000000000000000000000000000000000000000000000000005f52604160045260245ffd5b9081602091031261007c575173ffffffffffffffffffffffffffffffffffffffff8116810361007c5790565b7f3dd25e0047d6d00b4d8443336d6cde00c8d01c381664a6499f183b835193c1605473ffffffffffffffffffffffffffffffffffffffff811615158061027b575b61026657506040517f9494600700000000000000000000000000000000000000000000000000000000815260208160048173ffffffffffffffffffffffffffffffffffffffff7f000000000000000000000000431871229103b780868f8c6bb820cd16ecf942bc165afa908115610270575f91610244575090565b610266915060203d602011610269575b61025e81836100ee565b81019061015c565b90565b503d610254565b6040513d5f823e3d90fd5b50803b15156101c9565b5f8061028f610188565b368280378136915af43d5f803e156102a5573d5ff35b3d5ffdfea26469706673582212203bc1598ddc59c91f5a6f530659c9d35d40b1bcc9b34092e0e7db6f835309c56664736f6c634300081c0033";
function chain({ code = {}, slots = {}, impl = {} }) {
  return async (method, [x, y]) => {
    if (method === "eth_getCode") return code[x.toLowerCase()] || "0x";
    if (method === "eth_getStorageAt") return slots[y] || ZERO;
    if (method === "eth_call") { const r = impl[x.to.toLowerCase()]; if (!r) throw new Error("execution reverted"); return word(r); }
    throw new Error(method);
  };
}

test("scan reads selectors; proxyOf tells an instruction from data", () => {
  const a = scan(TOKEN_CODE); assert.ok(a.sels.has("a9059cbb") && a.sels.has("40c10f19"));
  assert.equal(proxyOf(TOKEN_CODE), null);
  assert.deepEqual(proxyOf(FORWARDER), {}); assert.deepEqual(proxyOf(WETH), {});
});
test("every shape of minimal clone is a fixed copy", () => {
  const A = IMPL.slice(2);
  for (const c of [`363d3d373d3d3d363d73${A}5af43d82803e903d91602b57fd5bf3`, `365f5f375f5f365f73${A}5af43d5f5f3e5f3d91602a57fd5bf3`,
    `366000600037611000600036600073${A}5af4602c57600080fd5b6110006000f3`, `60806040527f000000000000000000000000${A}365f80375f80365f845af43d5f803e5f3dfe`]) assert.deepEqual(proxyOf("0x" + c), { to: IMPL }, c.slice(0, 20));
});

for (const kind of ["eip1967", "openzeppelin_old", "eip1822"])
  test(`${kind} slot: upgradeable, and the implementation's code is the one checked`, async () => {
    const r = await findCode(chain({ code: { [T]: FORWARDER, [IMPL]: TOKEN_CODE }, slots: { [SLOTS[kind]]: word(IMPL) } }), T);
    assert.deepEqual([r.upgradeable, r.implementation, r.kind, r.logic], [true, IMPL, kind, TOKEN_CODE]);
  });

test("beacon: upgradeable, implementation asked from the beacon", async () => {
  const r = await findCode(chain({ code: { [T]: FORWARDER, [IMPL]: TOKEN_CODE }, slots: { [SLOTS.beacon]: word(BEACON) }, impl: { [BEACON]: IMPL } }), T);
  assert.deepEqual([r.upgradeable, r.implementation, r.logic], [true, IMPL, TOKEN_CODE]);
});

test("WETH on Arc: asks a factory for its code, so it can be replaced", async () => {
  const r = await findCode(chain({ code: { [T]: WETH, [IMPL]: TOKEN_CODE }, impl: { [T]: IMPL } }), T);
  assert.deepEqual([r.upgradeable, r.implementation, r.kind], [true, IMPL, "custom"]);
});

test("a proxy with the address written into its own code is fixed", async () => {
  const r = await findCode(chain({ code: { [T]: "0x73" + IMPL.slice(2) + "5af400", [IMPL]: TOKEN_CODE }, impl: { [T]: IMPL } }), T);
  assert.deepEqual([r.upgradeable, r.kind, r.logic], [false, "clone", TOKEN_CODE]);
});

test("a proxy whose real code can't be found is never called safe", async () => {
  const r = await findCode(chain({ code: { [T]: FORWARDER } }), T);
  assert.deepEqual([r.upgradeable, r.implementation], [null, null]);
});

test("plain tokens and minimal clones are not upgradeable", async () => {
  assert.equal((await findCode(chain({ code: { [T]: "0x63a9059cbbf400" } }), T)).upgradeable, false); // its own transfer(), a library call elsewhere
  assert.equal((await findCode(chain({ code: { [T]: "0x6001f400a9059cbb0040" } }), T)).upgradeable, false); // transfer() listed in a table (Vyper)
  const clone = "0x363d3d373d3d3d363d73" + IMPL.slice(2) + "5af43d82803e903d91602b57fd5bf3";
  const r = await findCode(chain({ code: { [T]: clone, [IMPL]: TOKEN_CODE } }), T);
  assert.deepEqual([r.upgradeable, r.kind, r.implementation], [false, "clone", IMPL]);
  assert.equal(await findCode(chain({}), T), null);
});

test("a node that doesn't answer is an error, not a clean result", async () => {
  await assert.rejects(findCode(async m => { if (m === "eth_getCode") return FORWARDER; throw new Error("no answer"); }, T));
});
