import assert from "node:assert/strict";
import worker from "../src/index.js";
import { resetCache, todayStr, addDays } from "../src/model.js";

const TOKEN = "t".repeat(40);
const UID = "11111111-2222-3333-4444-555555555555";
const env = { MCP_TOKEN: TOKEN, SUPABASE_URL: "https://fake.supabase.test", SUPABASE_SERVICE_KEY: "service-key", USER_ID: UID, TIMEZONE: "Asia/Manila" };

// ---- fixture, shaped like the app's saved state ----
const today = todayStr(env.TIMEZONE);
const state = {
  rev: 5,
  habits: [
    { id: "h0", name: "Workout", rep: "daily", days: [0, 1, 2, 3, 4, 5, 6], every: 1, start: addDays(today, -30), note: "" },
    { id: "h1", name: "Read 20 minutes", rep: "every", every: 2, start: addDays(today, -4), note: "paper books" },
  ],
  log: { [addDays(today, -1)]: { h0: 1 }, [addDays(today, -2)]: { h0: 1 }, [today]: { h0: 1 } },
  cats: [{ id: "c_business", name: "Business", color: "#35B79D" }],
  nt: { f: { hyg: { cap: 3 } } },
  cur: "t1",
  tasks: [
    { id: "t1", name: "Launch portfolio site", list: "closed", pri: "high", cat: "c_business", touched: Date.now() - 2 * 864e5, active: "s1",
      scopes: [
        { id: "s1", name: "Content", subs: [
          { id: "u1", t: "Write the about page", a: "Open a blank doc", td: 1, ad: 1 },
          { id: "u2", t: "Pick three project photos", a: "Copy them into one folder", td: 0, ad: 0 } ] },
        { id: "s2", name: "Scope B", subs: [{ id: "u3", t: "Choose a template", a: "Open three template sites", td: 0, ad: 0 }] } ] },
    { id: "t2", name: "Study for finals", list: "closed", touched: Date.now() - 25 * 864e5, active: "s3",
      scopes: [{ id: "s3", name: "Past papers", subs: [{ id: "u4", t: "Finish 2023 paper", a: "Set a 90-minute timer", td: 0, ad: 0 }] }] },
    { id: "t3", name: "Renew passport", list: "open", touched: Date.now(), scopes: [] },
    { id: "t4", name: "Study abroad plan", list: "open", touched: Date.now(), scopes: [] },
  ],
  plan: { date: today, focus: [{ taskId: "t1", est: 90, act: 30, start: "09:00", done: 0 }], ints: [{ id: "i1", t: "10:05 AM", x: "Phone call", m: 10, s: "" }], grid: [] },
};
const noteRows = [
  { key: "t|t1||dw", body: "Three clients can find me online" },
  { key: "t|t1||note", body: "Keep it simple.\nNo blog yet." },
  { key: "s|s1||note", body: "Use the real photos, not stock" },
  { key: "u|s1|u2|note", body: "Ask Maria for the beach photo" },
];

const calls = [];
globalThis.fetch = async (url, init = {}) => {
  calls.push({ url: String(url), method: init.method || "GET", headers: init.headers });
  const u = new URL(url);
  const respond = (rows) => new Response(JSON.stringify(rows), { status: 200, headers: { "Content-Type": "application/json" } });
  if (u.pathname.endsWith("/user_data")) {
    assert.equal(u.searchParams.get("user_id"), `eq.${UID}`, "must filter by the owner id");
    return respond([{ json: JSON.stringify(state), rev: 5, updated_at: "2026-12-13T02:00:00Z" }]);
  }
  if (u.pathname.endsWith("/item_notes")) {
    assert.equal(u.searchParams.get("user_id"), `eq.${UID}`);
    return respond(noteRows);
  }
  return new Response("[]", { status: 404 });
};

const post = (body, { path = `/mcp/${TOKEN}`, headers = {}, method = "POST", raw } = {}) =>
  worker.fetch(new Request("https://w.test" + path, { method, headers: { "Content-Type": "application/json", ...headers }, body: method === "GET" ? undefined : raw ?? JSON.stringify(body) }), env);
const rpc = async (method, params, id = 1) => (await post({ jsonrpc: "2.0", id, method, params })).json();
const tool = async (name, args = {}) => {
  resetCache();
  const r = await rpc("tools/call", { name, arguments: args });
  assert.equal(r.result.isError, false, JSON.stringify(r));
  return r.result.content[0].text;
};

let passed = 0;
const t = async (name, fn) => { await fn(); passed++; console.log("ok -", name); };

await t("rejects missing and wrong tokens", async () => {
  assert.equal((await post({}, { path: "/mcp" })).status, 401);
  assert.equal((await post({}, { path: "/mcp/wrong-token" })).status, 401);
  assert.equal((await post({}, { path: "/mcp", headers: { Authorization: "Bearer nope" } })).status, 401);
});
await t("accepts the token in the URL or as a Bearer header", async () => {
  const a = await post({ jsonrpc: "2.0", id: 1, method: "ping" });
  assert.equal(a.status, 200);
  const b = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { path: "/mcp", headers: { Authorization: `Bearer ${TOKEN}` } });
  assert.equal(b.status, 200);
});
await t("refuses to run with a weak token", async () => {
  const r = await worker.fetch(new Request("https://w.test/mcp/short", { method: "POST", body: "{}" }), { ...env, MCP_TOKEN: "short" });
  assert.equal(r.status, 401);
});
await t("unknown paths are 404, GET is 405, bad JSON is a parse error", async () => {
  assert.equal((await worker.fetch(new Request("https://w.test/"), env)).status, 404);
  assert.equal((await post(null, { method: "GET" })).status, 405);
  assert.equal((await (await post(null, { raw: "{oops" })).json()).error.code, -32700);
});
await t("initialize negotiates the protocol version", async () => {
  const r = await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "x", version: "1" } });
  assert.equal(r.result.protocolVersion, "2025-03-26");
  assert.ok(r.result.capabilities.tools);
  const r2 = await rpc("initialize", { protocolVersion: "1999-01-01" });
  assert.equal(r2.result.protocolVersion, "2025-06-18");
});
await t("notifications get 202 and no body", async () => {
  const r = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(r.status, 202);
});
await t("with writes off, every tool is read-only", async () => {
  const r = await rpc("tools/list");
  assert.ok(r.result.tools.length >= 6);
  for (const x of r.result.tools) {
    assert.equal(x.annotations.readOnlyHint, true, x.name);
    assert.equal(x.annotations.destructiveHint, false, x.name);
    assert.ok(x.inputSchema && x.description, x.name);
    assert.ok(!/^(create|update|delete|set|add|write|edit|remove)/.test(x.name), "no write-like names: " + x.name);
  }
});
await t("unknown tool and unknown method give JSON-RPC errors", async () => {
  assert.equal((await rpc("tools/call", { name: "delete_task", arguments: {} })).error.code, -32602);
  assert.equal((await rpc("resources/list")).error.code, -32601);
});
await t("get_overview", async () => {
  const s = await tool("get_overview");
  assert.match(s, /Closed list: 2\/3/);
  assert.match(s, /Open list: 2/);
  assert.match(s, /Active task: Launch portfolio site \(33%\), active scope: Content/);
  assert.match(s, /Habits today: 1 of/);
  assert.match(s, /Launch portfolio site \| estimate 90 min, tracked 30 min, starts 09:00/);
  assert.match(s, /Untouched for 21\+ days: Study for finals/);
});
await t("get_active_task shows scopes, notes and done-when", async () => {
  const s = await tool("get_active_task");
  assert.match(s, /# Launch portfolio site/);
  assert.match(s, /priority: High \| category: Business \| progress: 33%/);
  assert.match(s, /Done when: Three clients can find me online/);
  assert.match(s, /## Scope: Content \(ACTIVE, 50%\)/);
  assert.match(s, /## Scope: Scope B \(backlog, 0%\)/);
  assert.match(s, /- \[x\] Write the about page \| physical action: Open a blank doc \(done\)/);
  assert.match(s, /Ask Maria for the beach photo/);
  assert.match(s, /> No blog yet\./);
});
await t("physical action never counts toward progress", async () => {
  const s = await tool("get_task", { task: "Study for finals" });
  assert.match(s, /progress: 0%/);
});
await t("list_tasks filters and sorts", async () => {
  const all = await tool("list_tasks");
  assert.match(all, /Tasks \(4\)/);
  assert.ok(all.indexOf("Launch portfolio site") < all.indexOf("Renew passport"), "closed first");
  const high = await tool("list_tasks", { priority: "high" });
  assert.match(high, /Tasks \(1\)/);
  const biz = await tool("list_tasks", { category: "business", list: "closed" });
  assert.match(biz, /Launch portfolio site/);
  assert.doesNotMatch(biz, /Study for finals/);
  assert.match(await tool("list_tasks", { list: "archived" }), /No tasks match/);
});
await t("get_task finds by id, part of name, and reports ambiguity", async () => {
  assert.match(await tool("get_task", { task: "t1" }), /# Launch portfolio site/);
  assert.match(await tool("get_task", { task: "passport" }), /# Renew passport/);
  assert.match(await tool("get_task", { task: "study" }), /More than one task matches/);
  assert.match(await tool("get_task", { task: "nothing-here" }), /No task matches/);
});
await t("get_today lists due habits, streak, plan and interruptions", async () => {
  const s = await tool("get_today");
  assert.match(s, /\[x\] Workout \| streak: 3 day/);
  assert.match(s, /Phone call \(10 min\)/);
});
await t("get_habits counts only scheduled days", async () => {
  const s = await tool("get_habits", { days: 7 });
  assert.match(s, /Workout \| every day \| 3\/7 done \| streak 3/);
  assert.match(s, /Read 20 minutes \| every 2 days/);
  assert.match(s, /paper books/);
  assert.match(await tool("get_habits", { days: 9999 }), /last 60 days/);
});
await t("search finds names and notes", async () => {
  const s = await tool("search", { query: "maria" });
  assert.match(s, /1 match/);
  assert.match(s, /Actionable "Pick three project photos" > Notes/);
  assert.match(await tool("search", { query: "zzzz" }), /No matches/);
});
await t("a Supabase failure becomes a clear tool error, not a crash", async () => {
  resetCache();
  const saved = globalThis.fetch;
  globalThis.fetch = async () => new Response("no", { status: 401 });
  const r = await rpc("tools/call", { name: "get_overview", arguments: {} });
  globalThis.fetch = saved;
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /HTTP 401/);
  assert.doesNotMatch(JSON.stringify(r), /service-key/);
});
await t("read tools only ever send GET requests", async () => {
  assert.ok(calls.length > 0);
  for (const c of calls) assert.equal(c.method, "GET", c.url);
});

// ---- write tools, against a fake database that enforces compare-and-swap ----
const db = { json: JSON.stringify(state), rev: 5, history: [], notes: new Map([["t|t1||note", { body: "Old note", v: 1 }]]), race: null };
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url), method = init.method || "GET", q = (k) => u.searchParams.get(k)?.replace("eq.", "");
  const body = init.body ? JSON.parse(init.body) : null;
  const ok = (x) => new Response(JSON.stringify(x), { status: 200 });
  if (u.pathname.endsWith("/user_data_history")) { db.history.push(body); return new Response(null, { status: 201 }); }
  if (u.pathname.endsWith("/user_data")) {
    assert.equal(q("user_id"), UID);
    if (method === "GET") return ok([{ json: db.json, rev: db.rev, updated_at: "2026-12-13T02:00:00Z" }]);
    if (db.race) { db.race(); db.race = null; } // a phone saves just before us
    if (Number(q("rev")) !== db.rev) return ok([]);
    db.json = body.json; db.rev = body.rev;
    return ok([{ rev: db.rev }]);
  }
  if (method === "POST") { db.notes.set(body.key, { body: body.body, v: 1 }); return ok([{ v: 1 }]); }
  const key = q("key"), row = db.notes.get(key);
  if (method === "GET") return ok(key ? (row ? [row] : []) : []);
  if (Number(q("v")) !== row.v) return ok([]);
  row.body = body.body; row.v++;
  return ok([{ v: row.v }]);
};
const on = { ...env, ALLOW_WRITES: "true" };
const write = async (name, args, e = on) => {
  const r = await worker.fetch(new Request(`https://w.test/mcp/${TOKEN}`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), e);
  return (await r.json());
};
const good = async (name, args) => { const r = await write(name, args); assert.equal(r.result.isError, false, JSON.stringify(r)); return r.result.content[0].text; };
const bad = async (name, args, re) => { const before = db.json; const r = await write(name, args); assert.equal(r.result.isError, true, name); assert.match(r.result.content[0].text, re); assert.equal(db.json, before); };
const app = () => JSON.parse(db.json);

await t("write tools are hidden and refused when ALLOW_WRITES is off", async () => {
  assert.equal((await write("add_task", { name: "x" }, env)).error.code, -32602);
});
await t("add_task saves, raises rev and keeps a backup", async () => {
  await good("add_task", { name: "Buy a desk", priority: "low", category: "business" });
  assert.ok(db.rev > 5);
  assert.equal(app().rev, db.rev);
  assert.equal(app().tasks.at(-1).cat, "c_business");
  assert.equal(db.history.at(-1).rev, 5);
});
await t("a save that happens in between is kept", async () => {
  db.race = () => { const S = app(); S.habits[0].name = "Gym"; db.json = JSON.stringify(S); db.rev += 1; };
  await good("add_task", { name: "Race task" });
  assert.equal(app().habits[0].name, "Gym");
  assert.ok(app().tasks.some((x) => x.name === "Race task"));
});
await t("app rules hold: full Closed list, active task, duplicates", async () => {
  await good("add_task", { name: "Third closed", list: "closed" });
  await bad("add_task", { name: "Fourth", list: "closed" }, /full \(3\)/);
  await bad("update_task", { task: "t1", list: "open" }, /active task/);
  await bad("set_active_task", { task: "t2" }, /already active/);
  await bad("add_task", { name: "buy a desk" }, /already exists/);
  await bad("update_task", { task: "study", priority: "low" }, /More than one/);
});
await t("scopes and actionables: add, tick, next scope becomes active", async () => {
  await good("add_scope", { task: "passport", name: "Papers" });
  await good("add_actionable", { task: "passport", scope: "Papers", text: "Find birth certificate" });
  await good("update_actionable", { task: "t1", actionable: "project photos", done: true });
  assert.equal(app().tasks[0].active, "s2");
  await good("rename_scope", { task: "t1", scope: "Scope B", name: "Design" });
});
await t("set_note appends by default and can replace", async () => {
  await good("set_note", { task: "t1", notes: "New line" });
  assert.equal(db.notes.get("t|t1||note").body, "Old note\nNew line");
  await good("set_note", { task: "t1", scope: "s1", done_when: "Live", mode: "replace" });
  assert.equal(db.notes.get("s|s1||dw").body, "Live");
});
await t("habits: add, tick, untick, no future dates", async () => {
  await good("add_habit", { name: "Stretch", repeat: "days", days: ["mon", "thu"] });
  assert.deepEqual(app().habits.at(-1).days, [0, 3]);
  await good("set_habit_done", { habit: "gym", done: false });
  assert.equal(app().log[today].h0, undefined);
  await good("set_habit_done", { habit: "gym", done: true });
  assert.equal(app().log[today].h0, 1);
  await bad("set_habit_done", { habit: "gym", done: true, date: addDays(today, 1) }, /between/);
});

console.log(`\n${passed} checks passed`);
