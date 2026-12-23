// x402 payments for Cadence's Pro tools: an agent pays a few tenths of a cent in USDC on Arc or Base per call.
//
// Standard: x402 v2, scheme "exact" (an EIP-3009 transferWithAuthorization the agent signs). Every 402 answer lists both
// networks, and the agent pays on whichever it holds USDC on. The reports are about Arc either way. Settled by Circle's Facilitator Service (https://developers.circle.com/facilitator-service), which broadcasts the
// transfer and pays the gas. Over MCP the payment rides in params._meta["x402/payment"] (x402 MCP transport spec);
// over plain HTTP in the PAYMENT-SIGNATURE header (x402 HTTP transport).
//
// Money only ever moves from the agent's wallet to PAY_TO, the address of SELLER_PRIVATE_KEY (a receive-only wallet
// that exists just for this). Circle wants every request signed by that key ("seller proof"). The Worker never
// sends anything except sweep(): PAY_TO's USDC to the Chord Treasury Safe, a fixed address that exists on both networks.

import { Wallet, keccak256, toUtf8Bytes, hexlify, randomBytes, verifyTypedData, getAddress } from "ethers";

// Listed in the order a 402 offers them. Arc stays first: a buyer that only reads the first offer (such as the try-it box on
// chordotc.com/cadence) keeps paying on Arc. USDC's signing name differs: "USDC" on Arc, "USD Coin" on Base.
export const NETWORKS = {
  "eip155:5042": { label: "Arc", chainId: 5042, usdc: "0x3600000000000000000000000000000000000000", usdcName: "USDC", gasIsUsdc: true },
  "eip155:8453": { label: "Base", chainId: 8453, usdc: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", usdcName: "USD Coin", gasIsUsdc: false,
    rpcs: ["https://mainnet.base.org", "https://base-rpc.publicnode.com"] },
};
export const PAID_ON = Object.entries(NETWORKS).map(([id, n]) => `${n.label} (${id})`).join(" or ");
// Chord Treasury Safe. The same address is a Safe on both networks, and both need 2 signatures (Arc has 3 owners, Base 2).
// Checked on both chains on 23 Dec 2026.
export const SAFE = "0xc3FC2A5D1E7e2F5d597bE891e4BC36F117D9d4B6";
const FACILITATOR = "https://api.circle.com/v1/facilitator/x402";
const AUTH_TYPES = { TransferWithAuthorization: [
  { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
  { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }] };
const PROOF_TYPES = { SellerRequest: [
  { name: "purpose", type: "string" }, { name: "method", type: "string" }, { name: "bodyHash", type: "bytes32" },
  { name: "network", type: "string" }, { name: "payTo", type: "address" }, { name: "nonce", type: "bytes32" },
  { name: "issuedAt", type: "uint64" }, { name: "expiresAt", type: "uint64" }] };

/** The seller wallet, or null when payments aren't set up (Pro tools then say so instead of charging). */
export function seller(env) {
  const k = (env.SELLER_PRIVATE_KEY || "").trim();
  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(k)) return null;
  return new Wallet(k.startsWith("0x") ? k : "0x" + k);
}

/** What a call costs, once per network. `_resource` and `_extensions` ride along for the 402 body only. */
export function requirements(env, price, resourceUrl, description) {
  const w = seller(env);
  const accepts = Object.entries(NETWORKS).map(([network, n]) => ({
    scheme: "exact", network, amount: String(price), asset: n.usdc, payTo: w ? w.address : null,
    maxTimeoutSeconds: 300, extra: { name: n.usdcName, version: "2" } }));
  return { accepts, _resource: { url: resourceUrl, description, mimeType: "application/json" } };
}

export function paymentRequired(req, error = "Payment required") {
  return { x402Version: 2, error, resource: req._resource, accepts: req.accepts, ...(req._extensions ? { extensions: req._extensions } : {}) };
}

/** One JSON-RPC question, trying the next node if one fails or takes over 6 s. `revert` answers come back as errors too. */
async function ask(urls, method, params, label) {
  let last;
  for (const url of urls) {
    try {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(6000) });
      const j = await r.json();
      if (typeof j.result !== "string" || j.result === "0x") throw new Error(j.error && j.error.message ? String(j.error.message).slice(0, 120) : "no answer");
      return j.result;
    } catch (e) { last = e; }
  }
  throw new Error(`couldn't read ${label} just now, try again (${last.name === "TimeoutError" ? "too slow" : last.message})`);
}
/** An eth_call on Base. */
export const baseCall = (network, to, data) => ask(NETWORKS[network].rpcs, "eth_call", [{ to, data }, "latest"], NETWORKS[network].label);

/** Checks a payment payload against what we asked for, before doing any work. Returns { payer, accepted } or throws. */
export async function checkPayment(payment, req, { rpcCall } = {}) {
  if (!payment || typeof payment !== "object") throw new Error("missing payment");
  if (payment.x402Version !== 2) throw new Error("x402Version must be 2");
  const a = payment.accepted || {};
  const ours = req.accepts.find(x => x.network === a.network);
  if (!ours) throw new Error(`payment doesn't match: pay on ${PAID_ON}`);
  if (a.scheme !== "exact" || String(a.asset).toLowerCase() !== ours.asset || String(a.amount) !== ours.amount
    || String(a.payTo || "").toLowerCase() !== String(ours.payTo).toLowerCase()) throw new Error("payment doesn't match the price or payee for this tool");
  const p = payment.payload || {}, au = p.authorization || {};
  if (!p.signature || !au.from) throw new Error("payment payload needs signature and authorization");
  if (String(au.to).toLowerCase() !== String(ours.payTo).toLowerCase()) throw new Error("authorization pays the wrong address");
  if (String(au.value) !== ours.amount) throw new Error("authorization amount doesn't match the price");
  const now = Math.floor(Date.now() / 1000);
  if (Number(au.validAfter) > now) throw new Error("authorization isn't valid yet");
  if (Number(au.validBefore) < now + 10) throw new Error("authorization has expired");
  if (!/^0x[0-9a-fA-F]{64}$/.test(au.nonce || "")) throw new Error("authorization nonce must be 32 bytes");
  const n = NETWORKS[ours.network];
  const domain = { name: n.usdcName, version: "2", chainId: n.chainId, verifyingContract: n.usdc };
  let signer;
  try {
    signer = verifyTypedData(domain, AUTH_TYPES, { from: au.from, to: au.to, value: au.value, validAfter: au.validAfter, validBefore: au.validBefore, nonce: au.nonce }, p.signature);
  } catch { throw new Error("payment signature is invalid"); }
  if (signer.toLowerCase() !== String(au.from).toLowerCase()) throw new Error("payment isn't signed by the payer");
  if (rpcCall) {
    const bal = BigInt(await rpcCall(ours.network, n.usdc, "0x70a08231" + au.from.toLowerCase().slice(2).padStart(64, "0")));
    if (bal < BigInt(ours.amount)) throw new Error(`the paying wallet doesn't hold enough USDC on ${n.label}`);
  }
  return { payer: getAddress(au.from), accepted: ours };
}

async function proofHeader(env, network, purpose, method, rawBody) {
  const w = seller(env);
  const issuedAt = Math.floor(Date.now() / 1000);
  const message = { purpose, method, bodyHash: keccak256(rawBody ? toUtf8Bytes(rawBody) : "0x"), network, payTo: w.address,
    nonce: hexlify(randomBytes(32)), issuedAt, expiresAt: issuedAt + 300 };
  const domain = { name: "Circle Facilitator Seller Request", version: "1", chainId: NETWORKS[network].chainId };
  const signature = await w.signTypedData(domain, PROOF_TYPES, message);
  const envelope = { version: 1, signature, network, payTo: w.address, nonce: message.nonce, issuedAt, expiresAt: issuedAt + 300 };
  return btoa(JSON.stringify(envelope)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function headers(env, proof) {
  const h = { "content-type": "application/json", "Facilitator-Seller-Proof": proof };
  if (env.CIRCLE_API_KEY) h.authorization = "Bearer " + env.CIRCLE_API_KEY;
  return h;
}

/** Asks Circle to settle on the network the agent chose. Returns { success, transaction, payer, network } or { success:false, error }. */
export async function settle(env, payment, accepted, fetchImpl = fetch) {
  const network = accepted.network;
  const body = JSON.stringify({ x402Version: 2, paymentPayload: payment, paymentRequirements: accepted });
  let r, j;
  try {
    r = await fetchImpl(FACILITATOR + "/settle", { method: "POST", headers: headers(env, await proofHeader(env, network, "settle", "POST", body)), body });
    j = await r.json().catch(() => ({}));
  } catch (e) { return { success: false, error: "facilitator unreachable: " + e.message }; }
  if (j.success) return { success: true, transaction: j.transaction, payer: j.payer, network: j.network || network };
  const status = j.extensions?.["settlement-status"];
  if (j.errorReason === "settlement_pending" && status?.paymentId) {
    for (let i = 0; i < 8; i++) {
      await new Promise(res => setTimeout(res, 1000));
      try {
        const s = await fetchImpl(FACILITATOR + "/status/" + status.paymentId, { method: "GET", headers: headers(env, await proofHeader(env, network, "status", "GET", "")) });
        const sj = await s.json();
        if (sj.status === "completed") return { success: true, transaction: sj.transaction, payer: sj.payer, network: sj.network || network };
        if (sj.status === "failed") return { success: false, error: "settlement failed: " + (sj.reason || "unknown") };
      } catch { /* keep polling */ }
    }
    return { success: false, error: "settlement still pending; nothing was delivered. Payment id " + status.paymentId };
  }
  return { success: false, error: `settlement refused (HTTP ${r.status}${j.errorReason ? ", " + j.errorReason : ""}${j.message ? ": " + j.message : ""})` };
}

/**
 * Sends PAY_TO's USDC to the Safe on each network, when there's at least `min` there. Arc pays gas in USDC, so a little
 * stays behind. Base pays gas in ETH, so PAY_TO needs a few cents of ETH on Base before its income there can move; until
 * then it just waits in PAY_TO. One network failing never stops the other.
 */
export async function sweep(env, arcRpcs, min = 1_000000n) {
  const w = seller(env);
  if (!w) return { swept: false, reason: "payments not set up" };
  const out = {};
  for (const n of Object.values(NETWORKS)) {
    try {
      const rpc = async (method, params) => ask(n.rpcs || arcRpcs, method, params, n.label);
      const word = (x) => x.toString(16).replace(/^0x/, "").toLowerCase().padStart(64, "0");
      const bal = BigInt(await rpc("eth_call", [{ to: n.usdc, data: "0x70a08231" + word(w.address) }, "latest"]));
      if (bal < min) { out[n.label] = { swept: false, reason: `balance ${bal} below the ${min} minimum`, balance: bal.toString() }; continue; }
      if (!n.gasIsUsdc && BigInt(await rpc("eth_getBalance", [w.address, "latest"])) === 0n) {
        out[n.label] = { swept: false, reason: `needs a little ETH on ${n.label} for gas`, balance: bal.toString() }; continue;
      }
      const amount = n.gasIsUsdc ? bal - 20000n : bal; // 0.02 USDC stays on Arc for gas
      const data = "0xa9059cbb" + word(SAFE) + word(amount);
      const [nonce, gas, price] = await Promise.all([rpc("eth_getTransactionCount", [w.address, "latest"]),
        rpc("eth_estimateGas", [{ from: w.address, to: n.usdc, data }]), rpc("eth_gasPrice", [])]);
      const raw = await w.signTransaction({ type: 0, chainId: n.chainId, nonce: Number(nonce), to: n.usdc, data, value: 0n,
        gasLimit: BigInt(gas) * 13n / 10n, gasPrice: BigInt(price) * 12n / 10n });
      const tx = keccak256(raw); // the same signed transaction can go to a second node: it can only land once
      try { await rpc("eth_sendRawTransaction", [raw]); }
      catch (e) { if (!/already known|nonce too low/i.test(e.message)) throw e; }
      out[n.label] = { swept: true, amount: amount.toString(), to: SAFE, tx };
    } catch (e) { out[n.label] = { swept: false, reason: e.message }; }
  }
  return out;
}
