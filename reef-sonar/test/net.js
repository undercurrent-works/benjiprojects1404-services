// A pretend chain 1404, Reef API, Telegram and Discord, for tests. world: { height, rB, rT, events, swaps, ...}.
// Optional in world: pools (default one, SHARK), logsFor(filter), balance(address, block), offer(id), lock(id), locks(pair),
// refuses(url): this node turns down part of a batch,
// trader (who sent every transaction), telegram(method, body) -> status.
export const W = (n) => BigInt(n).toString(16).padStart(64, "0"), AW = (a) => a.toLowerCase().slice(2).padStart(64, "0");
export const WBDAG = "0x62ba5c4f067989a7f6644488c875bea69bfa1fba", PAIR = "0x00000000000000000000000000000000000000aa", TOKEN = "0x00000000000000000000000000000000000000bb";
export const KITCHEN = "0xf30f5e4f46acae803815b82cfec5cd8fc77ef394";
export function fakeNet(world) {
  const posts = []; posts.calls = 0; posts.asked = [];
  const pools = world.pools || [{ pair: PAIR, token: TOKEN, symbol: "SHARK", decimals: 18 }];
  globalThis.fetch = async (url, init = {}) => {
    posts.calls++;
    const u = String(url);
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
    if (u.startsWith("https://reefdex.fyi/api/v1/pairs")) return json({ pairs: pools });
    if (u.startsWith("https://api.telegram.org/file/")) return new Response(new Uint8Array([0xff, 0xd8, 0xff]));
    if (u.endsWith("/setMyProfilePhoto")) { posts.push({ to: "bot", method: "setMyProfilePhoto", body: Object.fromEntries(init.body) }); return json({ ok: true, result: true }); }
    if (u.startsWith("https://api.telegram.org/")) {
      const method = u.split("/").pop(), body = JSON.parse(init.body), status = (world.telegram && world.telegram(method, body)) || 200;
      posts.push({ to: method === "sendMessage" ? "tg" : "bot", method, body, status });
      return json({ ok: status === 200, result: method === "getChat" && world.picture ? { photo: { big_file_id: "B" } } : method === "getFile" ? { file_path: "photos/file_1.jpg" } : true }, status);
    }
    if (u.startsWith("https://discord.com/")) { posts.push({ to: "dc", body: JSON.parse(init.body) }); return new Response("{}"); }
    if (!init.body) throw new Error("unexpected fetch " + u);
    const body = JSON.parse(init.body);
    if (Array.isArray(body) && world.maxBatch && body.length > world.maxBatch(u)) return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "batch too large" } });
    const one = (c) => {
      posts.asked.push(c);
      if (c.method === "eth_blockNumber") return "0x" + world.height.toString(16);
      if (c.method === "eth_getLogs") {
        const f = c.params[0], own = world.logsFor && world.logsFor(f); if (own) return own;
        return f.topics ? (Array.isArray(f.topics[0]) ? world.swaps : []) : world.events;
      }
      if (c.method === "eth_getBlockByNumber") return { timestamp: "0x" + (1_000_000 + parseInt(c.params[0], 16)).toString(16) };
      if (c.method === "eth_getTransactionByHash") return { from: world.trader || "0x" + "9".repeat(40) };
      if (c.method === "eth_getBalance") {
        const own = world.balance && world.balance(c.params[0], c.params[1]); if (own !== undefined && own !== null && own !== false) return "0x" + BigInt(own).toString(16);
        return c.params[0] === WBDAG ? "0x" + W(10n ** 24n) : "0x0"; // WBDAG backed, Router empty
      }
      const { to, data } = c.params[0];
      if (data.startsWith("0x70a08231")) return data.slice(34) === "bd6fba41ab84292163a599510a12d6bf8b7ccc76" ? "0x" + W(0) // Router holds no WBDAG
        : "0x" + W(10n ** 30n);                                                                  // pools hold plenty
      if (data === "0x0dfe1681") return "0x" + AW(WBDAG);                                   // token0
      if (data === "0x0902f1ac") { const r = (world.reserves || {})[to]; return "0x" + W(r ? r[0] : world.rB) + W(r ? r[1] : world.rT) + W(0); } // getReserves
      if (data.startsWith("0x4579268a") && world.offer) return world.offer(parseInt(data.slice(10), 16));
      if (data.startsWith("0xd68f4dd1") && world.lock) return world.lock(parseInt(data.slice(10), 16));
      if (data.startsWith("0x75b99371")) { const ids = (world.locks && world.locks("0x" + data.slice(34))) || []; return "0x" + W(32) + W(ids.length) + ids.map(W).join(""); } // locksForToken
      if (data === "0x18160ddd") return "0x" + W(10n ** 24n);
      return null;
    };
    if (Array.isArray(body) && world.refuses && world.refuses(u)) return json(body.map((c, i) => (i % 3 === 1 ? { jsonrpc: "2.0", id: c.id, error: { code: -32005, message: "rate limit exceeded" } } : { jsonrpc: "2.0", id: c.id, result: one(c) })));
    return json(Array.isArray(body) ? body.map((c) => ({ jsonrpc: "2.0", id: c.id, result: one(c) })) : { jsonrpc: "2.0", id: 1, result: one(body) });
  };
  return posts;
}
