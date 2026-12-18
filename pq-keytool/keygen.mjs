// Makes one ML-DSA-65 (FIPS 204) post-quantum key pair for Circle's PQ Registry, entirely on this computer.
//   node keygen.mjs <label>        e.g.  node keygen.mjs safe-owner-1
// Writes keys/<label>-PRIVATE.json (keep it offline, like a seed phrase) and keys/<label>-register.txt
// (the two values to paste into register(scheme, payload) on the explorer). Nothing is sent anywhere.
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";

const SCHEME = "0x0000000000000000000000000000000000000000010000000000000000020008"; // ML-DSA-65, Circle's predefined code
const REGISTRY = { arc: "0x878231F41DA08c3F5dE43a3dD552634262De2BD8", arcTestnet: "0x316987154ce657B7Fb0BA56F67Fb784966774A5e" };
const hex = (b) => "0x" + Buffer.from(b).toString("hex");

const label = (process.argv[2] || "").trim();
if (!/^[a-z0-9-]{1,40}$/.test(label)) { console.error("Give a label, e.g.  node keygen.mjs safe-owner-1  (lower case, digits and -)"); process.exit(1); }
mkdirSync("keys", { recursive: true, mode: 0o700 });
const priv = `keys/${label}-PRIVATE.json`, reg = `keys/${label}-register.txt`;
if (existsSync(priv)) { console.error(`${priv} already exists. Pick another label; never overwrite a key you may have registered.`); process.exit(1); }

const seed = randomBytes(32);                       // the whole key comes from these 32 bytes
const { publicKey, secretKey } = ml_dsa65.keygen(seed);
if (publicKey.length !== 1952) throw new Error("unexpected public key size " + publicKey.length);

// Self-check: sign and verify, and rebuild the same key from the seed.
const msg = new TextEncoder().encode("Chord OTC PQ Registry self-check " + new Date().toISOString());
const sig = ml_dsa65.sign(msg, secretKey);
if (!ml_dsa65.verify(sig, msg, publicKey)) throw new Error("self-check failed: signature did not verify");
if (hex(ml_dsa65.keygen(seed).publicKey) !== hex(publicKey)) throw new Error("self-check failed: seed does not rebuild the key");

const made = new Date().toISOString();
writeFileSync(priv, JSON.stringify({ label, scheme: "ML-DSA-65 (FIPS 204)", schemeCode: SCHEME, made,
  note: "POST-QUANTUM PRIVATE KEY. Keep offline (USB stick and a second copy). Anyone with the seed can rebuild the key. The seed alone is enough to recover it.",
  seed: hex(seed), publicKey: hex(publicKey), secretKey: hex(secretKey) }, null, 2) + "\n", { mode: 0o600 });
writeFileSync(reg, `PQ Registry on Arc: ${REGISTRY.arc}
Function: register(bytes32 scheme, bytes payload)
Call it FROM the wallet you are registering (${label}).

scheme:
${SCHEME}

payload (ML-DSA-65 public key, 1952 bytes):
${hex(publicKey)}
`);
console.log(`Done: ${label}
  Private key (keep offline, never share): ${priv}
  Values to register:                      ${reg}
  Self-check: signed and verified OK. Public key 1952 bytes.

Next:
  1. Copy ${priv} to a USB stick (and a second backup), then delete it from this PC.
  2. On the Arc explorer, open ${REGISTRY.arc} > Write contract, connect the ${label} wallet,
     and call register with the scheme and payload from ${reg}.`);
