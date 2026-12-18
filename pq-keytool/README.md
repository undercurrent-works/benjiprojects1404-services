# pq-keytool

Makes an ML-DSA-65 (FIPS 204) post-quantum key pair for [Circle's PQ Registry](https://developers.circle.com/pq-registry),
on your own computer. Nothing is sent anywhere. Used to register the wallets that control the Chord Safe.

```
cd pq-keytool && npm ci
node keygen.mjs safe-owner-1
node keygen.mjs safe-owner-2
```

Each run writes to `keys/` (git-ignored):

- `<label>-PRIVATE.json`: the post-quantum private key and its 32-byte seed. Keep it offline like a seed phrase
  (USB stick plus a second copy), then delete it from the PC. The registration only helps later if you can
  still produce this key.
- `<label>-register.txt`: the scheme code and public key to paste into `register(bytes32 scheme, bytes payload)`.

Register on Arc mainnet at `0x878231F41DA08c3F5dE43a3dD552634262De2BD8` (explorer > Write contract), sent **from**
the wallet being registered (the registry binds `msg.sender`). Gas only, no fee. A registration is permanent and
public, and it is a dated record, not proof of ownership; it doesn't protect funds by itself.

Library: `@noble/post-quantum` 0.7.1, pinned. The tool signs and verifies a test message and rebuilds the key from
the seed before writing anything.
