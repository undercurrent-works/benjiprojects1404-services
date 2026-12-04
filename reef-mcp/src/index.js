// Reef MCP: an MCP server for BlockDAG chain 1404 (community side): Reef DEX, Nodal, Handshake OTC and Reef Lock.
// Stateless JSON-RPC over HTTP at POST /mcp. Read-and-prepare only: no keys, nothing is signed or sent.
import { TOOLS } from "./tools.js";

const SERVER = { name: "reef-mcp", title: "Reef MCP (BlockDAG chain 1404)", version: "0.1.0" };
const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const HOME = "https://reefdex.fyi/mcp/";
const INSTRUCTIONS = "Reef MCP: live data for BlockDAG chain 1404 (the community-run side): Reef DEX quotes, pools and depth, wallet positions, token safety checks, Nodal best routes, Handshake OTC offers and chain health. " +
  "Nothing here signs or sends anything. To act, use reef_prepare: it returns a link that opens Reef, Nodal or Handshake with the form filled in, and the person checks and confirms in their own wallet. " +
  "If the chain seems stuck, call chain_status first. Run reef_token_safety before suggesting a trade in an unfamiliar token. Nothing returned is financial advice.";

const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, accept, mcp-protocol-version, mcp-session-id", "access-control-expose-headers": "mcp-session-id" };
const reply = (body, status = 200) => new Response(body == null ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...CORS } });
const ok = (id, result) => ({ jsonrpc: "2.0", id, result });
const err = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });

// BigInt can't go through JSON.stringify; turn any into strings.
const clean = (v) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));

export async function handle(msg, env) {
  const { id, method, params = {} } = msg || {};
  const isNotification = id === undefined || id === null;
  switch (method) {
    case "initialize": {
      const v = PROTOCOLS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOLS[0];
      return ok(id, { protocolVersion: v, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER, instructions: INSTRUCTIONS });
    }
    case "notifications/initialized": case "notifications/cancelled": return null;
    case "ping": return ok(id, {});
    case "tools/list": return ok(id, { tools: TOOLS.map(({ run, ...t }) => t) });
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === params.name);
      if (!tool) return err(id, -32602, "Unknown tool: " + params.name);
      try {
        const result = clean(await tool.run(params.arguments || {}, env));
        return ok(id, { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], structuredContent: result, isError: false });
      } catch (e) {
        return ok(id, { content: [{ type: "text", text: "Error: " + (e.shortMessage || e.message || e) }], isError: true });
      }
    }
    default:
      return isNotification ? null : err(id, -32601, "Method not found: " + method);
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === "/" && req.method === "GET") {
      return reply({ name: SERVER.name, title: SERVER.title, version: SERVER.version, home: HOME, mcp_endpoint: url.origin + "/mcp", transport: "streamable-http (stateless)",
        chain: "BlockDAG chain 1404 (community side)", tools: TOOLS.map((t) => t.name), read_only: true, signs_or_sends: "never: actions come back as links the person confirms in their own wallet",
        cost: "free", source: "https://github.com/undercurrent-works/benjiprojects1404-services/tree/main/reef-mcp" });
    }
    if (url.pathname !== "/mcp") return reply({ error: "not found" }, 404);
    if (req.method === "GET") return new Response("This MCP server doesn't stream; POST JSON-RPC to /mcp.", { status: 405, headers: { allow: "POST", ...CORS } });
    if (req.method !== "POST") return reply({ error: "method not allowed" }, 405);
    let body;
    try { body = await req.json(); } catch { return reply(err(null, -32700, "Parse error"), 400); }
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map((m) => handle(m, env)))).filter(Boolean);
      return out.length ? reply(out) : new Response(null, { status: 202, headers: CORS });
    }
    const res = await handle(body, env);
    return res ? reply(res) : new Response(null, { status: 202, headers: CORS });
  },
};
