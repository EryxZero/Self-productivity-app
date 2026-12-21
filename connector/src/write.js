// Write tools. Rules that keep the app's data safe:
//  1. Same compare-and-swap on user_data.rev that the app uses, so newer edits are never overwritten.
//  2. A copy of the old state goes into user_data_history before every change.
//  3. No delete tools. "Removing" a task means archiving it.
import {
  sbGet, sbSend, resetCache, todayStr, addDays, scopeDone, activeScope, habitDue, findTask, closedCap, noteKey,
} from "./model.js";

const NOTE_MAX = 1000; // the app's text box cuts longer notes when you edit them
const WD = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const newId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 7);
const low = (s) => String(s || "").trim().toLowerCase();
const fail = (m) => { throw new Error(m); };

function text(v, label, max = 200, allowEmpty = false) {
  if (typeof v !== "string") fail(`${label} must be text.`);
  const s = v.trim();
  if (!s && !allowEmpty) fail(`${label} cannot be empty.`);
  if (s.length > max) fail(`${label} is too long (max ${max} characters).`);
  return s;
}
const oneOf = (v, list, label) => (list.includes(v) ? v : fail(`${label} must be one of: ${list.join(", ")}.`));
const bool = (v, label) => (typeof v === "boolean" ? v : fail(`${label} must be true or false.`));

// Find by id, exact name, then part of the name. Never guess between two matches.
function pick(items, query, nameOf, label) {
  const q = low(query);
  if (!q) fail(`Give the ${label} name or id.`);
  const byId = items.find((x) => low(x.id) === q);
  if (byId) return byId;
  const exact = items.filter((x) => low(nameOf(x)) === q);
  const hits = exact.length ? exact : items.filter((x) => low(nameOf(x)).includes(q));
  if (hits.length === 1) return hits[0];
  if (!hits.length) fail(`No ${label} matches "${query}".`);
  return fail(`More than one ${label} matches "${query}": ` + hits.slice(0, 8).map((x) => `${nameOf(x)} (id ${x.id})`).join("; "));
}
const task = (S, q) => { const r = findTask(S, q); return r.task || fail(r.error); };
const scope = (t, q) => pick(t.scopes || [], q, (s) => s.name, "scope");
function actionable(t, scopeQ, q) {
  const scopes = scopeQ ? [scope(t, scopeQ)] : t.scopes || [];
  const all = scopes.flatMap((s) => (s.subs || []).map((u) => ({ id: u.id, u, s })));
  return pick(all, q, (x) => x.u.t, "actionable");
}
function category(S, name) {
  const cats = S.cats || [];
  const c = cats.find((x) => low(x.name) === low(name));
  return c ? c.id : fail(`No category "${name}". Available: ${cats.map((x) => x.name).join(", ") || "none saved yet"}.`);
}
function roomInClosed(S) {
  const cap = closedCap(S);
  if (S.tasks.filter((t) => t.list === "closed").length >= cap) fail(`The Closed list is full (${cap}). Move one task to Open first.`);
}
// Same rule as the app: if the active scope is missing or complete, pick the next one.
function fixActiveScope(t) {
  if (activeScope(t)) return;
  const n = t.scopes.find((s) => !scopeDone(s) && s.subs.length) || t.scopes.find((s) => !scopeDone(s));
  t.active = n ? n.id : null;
}
const touch = (t) => { t.touched = Date.now(); };

async function readState(env) {
  const uid = encodeURIComponent(env.USER_ID);
  const rows = await sbGet(env, `user_data?user_id=eq.${uid}&select=json,rev,updated_at&limit=1`);
  if (!rows.length) fail("No app data found for this user yet.");
  const S = JSON.parse(rows[0].json);
  S.tasks = Array.isArray(S.tasks) ? S.tasks : [];
  S.habits = Array.isArray(S.habits) ? S.habits : [];
  S.log = S.log && typeof S.log === "object" ? S.log : {};
  return { S, row: rows[0] };
}

// Read, change, save only if nobody else saved in between. Retry with fresh data if they did.
async function mutate(env, change) {
  const uid = encodeURIComponent(env.USER_ID);
  for (let attempt = 0; attempt < 4; attempt++) {
    const { S, row } = await readState(env);
    const message = change(S);
    const oldRev = Number(row.rev) || 0;
    const rev = Math.max(Date.now(), oldRev + 1);
    S.rev = rev;
    await sbSend(env, "POST", "user_data_history", {
      user_id: env.USER_ID, json: row.json, rev: oldRev, src_updated_at: row.updated_at, reason: "before_ai_write",
    }, "return=minimal");
    const saved = await sbSend(env, "PATCH", `user_data?user_id=eq.${uid}&rev=eq.${oldRev}&select=rev`, { json: JSON.stringify(S), rev });
    if (saved.length) { resetCache(); return `Saved. ${message}`; }
  }
  return fail("The app kept changing while saving. Nothing was written. Try again in a moment.");
}

async function setNote(env, args) {
  const { S } = await readState(env);
  const t = task(S, args.task);
  let kind = "t", id = t.id, sub = "", where = `task "${t.name}"`;
  if (args.actionable !== undefined) {
    const a = actionable(t, args.scope, args.actionable);
    [kind, id, sub, where] = ["u", a.s.id, a.u.id, `actionable "${a.u.t}"`];
  } else if (args.scope !== undefined) {
    const s = scope(t, args.scope);
    [kind, id, where] = ["s", s.id, `scope "${s.name}"`];
  }
  const mode = oneOf(args.mode ?? "append", ["append", "replace"], "mode");
  const wanted = [["dw", args.done_when, "Done when"], ["note", args.notes, "Notes"]].filter((x) => x[1] !== undefined);
  if (!wanted.length) fail("Give done_when, notes, or both.");
  const values = wanted.map(([field, v, label]) => [field, text(v, label, NOTE_MAX, mode === "replace"), label]);
  const uid = encodeURIComponent(env.USER_ID);
  const done = [];
  for (const [field, value, label] of values) {
    const key = noteKey(kind, id, sub, field);
    const q = `item_notes?user_id=eq.${uid}&key=eq.${encodeURIComponent(key)}`;
    let ok = false;
    for (let attempt = 0; attempt < 3 && !ok; attempt++) {
      const [old] = await sbGet(env, `${q}&select=body,v`);
      const body = mode === "append" && old?.body ? `${old.body}\n${value}` : value;
      if (body.length > NOTE_MAX) fail(`${label} would pass ${NOTE_MAX} characters. Use mode "replace" with a shorter text.${done.length ? ` Already saved: ${done.join(", ")}.` : ""}`);
      const saved = old
        ? await sbSend(env, "PATCH", `${q}&v=eq.${old.v}&select=v`, { body })
        : await sbSend(env, "POST", "item_notes?on_conflict=user_id,key&select=v", { user_id: env.USER_ID, key, body }, "resolution=ignore-duplicates,return=representation");
      ok = saved.length > 0;
    }
    if (!ok) fail(`${label} kept changing and was not saved.`);
    done.push(label);
  }
  resetCache();
  return `Saved. ${done.join(" and ")} on ${where} (${mode}).`;
}

const str = (description) => ({ type: "string", description });
const flag = (description) => ({ type: "boolean", description });
const PRI = { type: "string", enum: ["high", "med", "low"] };
const TASK = str("Task id, or part of the task name.");
const SCOPE = str("Scope id, or part of its name.");
const def = (name, title, description, properties, required, run, overwrites = false) => ({
  name, title, description, run, write: true, overwrites,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
});

export const writeTools = [
  def("add_task", "Add a task", "Adds a task to the Open list (default) or the Closed list.",
    { name: str("Task name."), list: { type: "string", enum: ["open", "closed"] }, priority: PRI, category: str("Existing category name.") },
    ["name"], (env, a) => mutate(env, (S) => {
      const name = text(a.name, "name");
      const list = oneOf(a.list ?? "open", ["open", "closed"], "list");
      if (S.tasks.some((t) => t.list !== "archived" && low(t.name) === low(name))) fail(`A task named "${name}" already exists.`);
      if (list === "closed") roomInClosed(S);
      S.tasks.push({ id: newId(), name, list, scopes: [], active: null, touched: Date.now(),
        pri: oneOf(a.priority ?? "med", PRI.enum, "priority"), cat: a.category ? category(S, a.category) : null });
      return `Added "${name}" to the ${list} list.`;
    })),

  def("update_task", "Change a task", "Renames a task, changes priority or category, or moves it between open, closed and archived.",
    { task: TASK, name: str("New name."), priority: PRI, category: str("Existing category name."), list: { type: "string", enum: ["open", "closed", "archived"] } },
    ["task"], (env, a) => mutate(env, (S) => {
      const t = task(S, a.task);
      const did = [];
      if (a.name !== undefined) { t.name = text(a.name, "name"); did.push("name"); }
      if (a.priority !== undefined) { t.pri = oneOf(a.priority, PRI.enum, "priority"); did.push("priority"); }
      if (a.category !== undefined) { t.cat = category(S, a.category); did.push("category"); }
      if (did.length) touch(t);
      if (a.list !== undefined && a.list !== t.list) {
        oneOf(a.list, ["open", "closed", "archived"], "list");
        if (a.list === "open" && S.cur === t.id && t.list === "closed") fail("This is the active task. Switch tasks in the app before moving it to Open.");
        if (a.list === "closed") roomInClosed(S);
        t.list = a.list;
        if (a.list !== "archived") touch(t);
        else if (S.cur === t.id) S.cur = null;
        did.push(`list (${a.list})`);
      }
      if (!did.length) fail("Nothing to change.");
      return `Changed ${did.join(", ")} of "${t.name}".`;
    }), true),

  def("set_active_task", "Choose the active task", "Sets the active task only when none is chosen. Switching tasks stays in the app, on purpose.",
    { task: TASK }, ["task"], (env, a) => mutate(env, (S) => {
      const cur = S.tasks.find((t) => t.id === S.cur && t.list === "closed");
      if (cur) fail(`"${cur.name}" is already active. Switch in the app, which has a countdown to stop impulse switching.`);
      const t = task(S, a.task);
      if (t.list !== "closed") fail("Only a Closed list task can be active.");
      S.cur = t.id;
      return `"${t.name}" is now the active task.`;
    })),

  def("add_scope", "Add a scope", "Adds a scope (a stage of work) to a task.",
    { task: TASK, name: str("Scope name.") }, ["task", "name"], (env, a) => mutate(env, (S) => {
      const t = task(S, a.task);
      const name = text(a.name, "name");
      t.scopes = t.scopes || [];
      if (t.scopes.some((s) => low(s.name) === low(name))) fail(`Scope "${name}" already exists.`);
      t.scopes.push({ id: newId(), name, subs: [] });
      fixActiveScope(t); touch(t);
      return `Added scope "${name}" to "${t.name}".`;
    })),

  def("rename_scope", "Rename a scope", "Renames one scope.",
    { task: TASK, scope: SCOPE, name: str("New name.") }, ["task", "scope", "name"], (env, a) => mutate(env, (S) => {
      const t = task(S, a.task), s = scope(t, a.scope);
      const old = s.name;
      s.name = text(a.name, "name"); touch(t);
      return `Renamed scope "${old}" to "${s.name}".`;
    }), true),

  def("add_actionable", "Add an actionable", "Adds an actionable to a scope, with an optional first physical action.",
    { task: TASK, scope: SCOPE, text: str("The actionable."), physical_action: str("One small physical first step.") },
    ["task", "scope", "text"], (env, a) => mutate(env, (S) => {
      const t = task(S, a.task), s = scope(t, a.scope);
      const words = text(a.text, "text", 500);
      s.subs = s.subs || [];
      if (s.subs.some((u) => low(u.t) === low(words))) fail(`"${words}" is already in this scope.`);
      s.subs.push({ id: newId(), t: words, a: a.physical_action === undefined ? "" : text(a.physical_action, "physical_action", 500, true), td: 0, ad: 0 });
      fixActiveScope(t); touch(t);
      return `Added "${words}" to scope "${s.name}".`;
    })),

  def("update_actionable", "Change or tick an actionable", "Edits an actionable or its physical action, or marks either one done or not done.",
    { task: TASK, scope: SCOPE, actionable: str("Actionable id, or part of its text."), text: str("New text."), physical_action: str("New physical action."), done: flag("Tick the actionable."), physical_action_done: flag("Tick the physical action.") },
    ["task", "actionable"], (env, a) => mutate(env, (S) => {
      const t = task(S, a.task);
      const { u, s } = actionable(t, a.scope, a.actionable);
      const did = [];
      if (a.text !== undefined) { u.t = text(a.text, "text", 500); did.push("text"); }
      if (a.physical_action !== undefined) { u.a = text(a.physical_action, "physical_action", 500, true); u.ad = 0; did.push("physical action"); }
      if (a.done !== undefined) { u.td = bool(a.done, "done") ? 1 : 0; did.push(u.td ? "done" : "not done"); }
      if (a.physical_action_done !== undefined) { u.ad = bool(a.physical_action_done, "physical_action_done") ? 1 : 0; did.push(u.ad ? "physical action done" : "physical action not done"); }
      if (!did.length) fail("Nothing to change.");
      fixActiveScope(t); touch(t);
      const all = t.scopes.every(scopeDone) ? " Every scope is now complete." : scopeDone(s) ? ` Scope "${s.name}" is complete.` : "";
      return `"${u.t}": ${did.join(", ")}.${all}`;
    }), true),

  def("set_note", "Write Done when or Notes", "Writes 'Done when' or 'Notes' on a task, scope or actionable. Appends by default; 'replace' overwrites.",
    { task: TASK, scope: SCOPE, actionable: str("Actionable id or part of its text."), done_when: str("Done when text."), notes: str("Notes text."), mode: { type: "string", enum: ["append", "replace"] } },
    ["task"], setNote, true),

  def("set_habit_done", "Tick a habit", "Marks a habit done or not done, for today or up to 7 days back.",
    { habit: str("Habit id or part of its name."), done: flag("true = done."), date: str("YYYY-MM-DD. Default: today.") },
    ["habit", "done"], (env, a) => mutate(env, (S) => {
      const h = pick(S.habits, a.habit, (x) => x.name, "habit");
      const today = todayStr(env.TIMEZONE || "Asia/Manila");
      const date = a.date ?? today;
      const allowed = Array.from({ length: 8 }, (_, i) => addDays(today, -i));
      if (!allowed.includes(date)) fail(`date must be between ${allowed[7]} and ${today}.`);
      const done = bool(a.done, "done");
      if (done && !habitDue(h, date)) fail(`"${h.name}" is not scheduled on ${date}.`);
      S.log[date] = S.log[date] || {};
      if (done) S.log[date][h.id] = 1; else delete S.log[date][h.id];
      return `"${h.name}" is ${done ? "done" : "not done"} for ${date}.`;
    }), true),

  def("add_habit", "Add a habit", "Creates a habit: every day, on chosen weekdays, or every N days.",
    { name: str("Habit name."), repeat: { type: "string", enum: ["daily", "days", "every"] }, days: { type: "array", items: { type: "string", enum: WD }, description: "For repeat=days." }, every: { type: "integer", minimum: 1, maximum: 365, description: "For repeat=every." }, time: str("HH:MM, 24-hour."), note: str("Note.") },
    ["name"], (env, a) => mutate(env, (S) => {
      const name = text(a.name, "name");
      if (S.habits.some((h) => low(h.name) === low(name))) fail(`Habit "${name}" already exists.`);
      const rep = oneOf(a.repeat ?? "daily", ["daily", "days", "every"], "repeat");
      let days = [0, 1, 2, 3, 4, 5, 6];
      if (rep === "days") {
        if (!Array.isArray(a.days) || !a.days.length) fail("Give the days, for example [\"mon\",\"thu\"].");
        days = [...new Set(a.days.map((d) => WD.indexOf(oneOf(low(d), WD, "days"))))].sort();
      }
      const every = a.every ?? 1;
      if (!Number.isInteger(every) || every < 1 || every > 365) fail("every must be a whole number from 1 to 365.");
      const time = a.time ?? "";
      if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) fail("time must look like 07:30.");
      S.habits.push({ id: newId(), name, color: "#35B79D", rep, days, every, start: todayStr(env.TIMEZONE || "Asia/Manila"), time, note: a.note === undefined ? "" : text(a.note, "note", 500, true) });
      return `Added habit "${name}".`;
    })),
];
