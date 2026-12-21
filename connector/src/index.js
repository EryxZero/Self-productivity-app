// MCP server for the productivity app (Cloudflare Worker, no dependencies).
// Protocol: MCP "Streamable HTTP", stateless, JSON replies only. Write tools need ALLOW_WRITES="true".
import { toolList, callTool } from "./tools.js";

const SUPPORTED = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER = { name: "productivity-app", title: "Productivity app", version: "2.0.0" };
const instructions = (env) =>
  "The person's productivity app: tasks (Closed and Open lists, scopes, actionables, 'Done when' and notes), today's focus plan and habits. Start with get_overview. " +
  (env.ALLOW_WRITES === "true"
    ? "Change data only when the person asks for it. Tick something as done only when they say they did it. After writing, say what changed. There is no delete tool."
    : "You cannot change anything; if the person wants a change, tell them what to edit in the app.");

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Accept, Mcp-Protocol-Version, Mcp-Session-Id",
  "Access-Control-Max-Age": "86400",
};
const json = (body, status = 200, extra = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS, ...extra } });
const rpcError = (id, code, message) => json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

// Compare two secrets without leaking where they differ (hash first, then XOR).
async function sameSecret(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(String(a))),
    crypto.subtle.digest("SHA-256", enc.encode(String(b))),
  ]);
  const xa = new Uint8Array(x), ya = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < xa.length; i++) diff |= xa[i] ^ ya[i];
  return diff === 0;
}

async function authorised(request, env, urlToken) {
  if (!env.MCP_TOKEN || env.MCP_TOKEN.length < 24) return false; // refuse to run with a weak or missing token
  const header = request.headers.get("Authorization") || "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (urlToken && (await sameSecret(urlToken, env.MCP_TOKEN))) return true;
  if (bearer && (await sameSecret(bearer, env.MCP_TOKEN))) return true;
  return false;
}

async function handleMessage(msg, env) {
  const { id, method, params } = msg || {};
  if (!method || typeof method !== "string") return { error: rpcErrorBody(id, -32600, "Invalid request") };
  const isNotification = id === undefined || id === null;
  switch (method) {
    case "initialize": {
      const asked = params && params.protocolVersion;
      return { result: { protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0], capabilities: { tools: { listChanged: false } }, serverInfo: SERVER, instructions: instructions(env) } , id };
    }
    case "ping":
      return { result: {}, id };
    case "tools/list":
      return { result: { tools: toolList(env) }, id };
    case "tools/call": {
      const name = params && params.name;
      try {
        const text = await callTool(env, name, params && params.arguments);
        if (text === null) return { error: rpcErrorBody(id, -32602, `Unknown tool: ${name}`) };
        return { result: { content: [{ type: "text", text }], isError: false }, id };
      } catch (e) {
        return { result: { content: [{ type: "text", text: `The request failed: ${e.message || e}` }], isError: true }, id };
      }
    }
    default:
      if (isNotification || method.startsWith("notifications/")) return null; // nothing to answer
      return { error: rpcErrorBody(id, -32601, `Method not found: ${method}`) };
  }
}
const rpcErrorBody = (id, code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const wrap = (r, id) => (r.error ? r.error : { jsonrpc: "2.0", id: r.id ?? id, result: r.result });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const m = url.pathname.match(/^\/mcp(?:\/([^/]+))?\/?$/);
    if (!m) return new Response("Not found", { status: 404 });
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (!(await authorised(request, env, m[1] ? decodeURIComponent(m[1]) : ""))) {
      return json({ error: "Unauthorized" }, 401, { "WWW-Authenticate": "Bearer" });
    }
    if (request.method !== "POST") return json({ error: "Use POST" }, 405, { Allow: "POST" });
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_KEY || !env.USER_ID) return json({ error: "Server is not configured" }, 500);

    let body;
    try { body = await request.json(); } catch { return rpcError(null, -32700, "Parse error"); }

    const batch = Array.isArray(body);
    const msgs = batch ? body : [body];
    if (!msgs.length) return rpcError(null, -32600, "Empty batch");
    const out = [];
    for (const msg of msgs) {
      const isRequest = msg && msg.id !== undefined && msg.id !== null && typeof msg.method === "string";
      const r = await handleMessage(msg, env);
      if (r && isRequest) out.push(wrap(r, msg.id));
      else if (r && r.error) out.push(r.error); // malformed message
    }
    if (!out.length) return new Response(null, { status: 202, headers: CORS }); // only notifications
    return json(batch ? out : out[0]);
  },
};
