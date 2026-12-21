// Data layer: Supabase requests and the app's rules. Writes are made only by write.js.
// The app keeps its whole state as JSON text in user_data.json, and the
// "Done when" / "Notes" fields in the item_notes table (see supabase/notes.sql).

const CACHE_MS = 10_000; // one chat turn can call several tools; this saves repeat reads
let cache = null;

export async function sbGet(env, path) {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
    method: "GET",
    headers: {
      apikey: env.SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}`,
      Accept: "application/json",
    },
  });
  if (!res.ok) throw new Error(`Supabase read failed (HTTP ${res.status})`);
  return res.json();
}

export async function sbSend(env, method, path, body, prefer = "return=representation") {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: env.SUPABASE_SERVICE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}`,
      "Content-Type": "application/json",
      Prefer: prefer,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Supabase write failed (HTTP ${res.status})`);
  return prefer.includes("return=minimal") ? [] : res.json();
}

export async function loadSnapshot(env, now = Date.now()) {
  if (cache && now - cache.at < CACHE_MS) return cache.data;
  const uid = encodeURIComponent(env.USER_ID);
  const [rows, noteRows] = await Promise.all([
    sbGet(env, `user_data?user_id=eq.${uid}&select=json,rev,updated_at&limit=1`),
    sbGet(env, `item_notes?user_id=eq.${uid}&select=key,body&body=neq.&limit=5000`),
  ]);
  if (!rows.length) throw new Error("No app data found for this user yet.");
  const S = JSON.parse(rows[0].json);
  S.tasks = Array.isArray(S.tasks) ? S.tasks : [];
  S.habits = Array.isArray(S.habits) ? S.habits : [];
  S.log = S.log && typeof S.log === "object" ? S.log : {};
  S.cats = Array.isArray(S.cats) ? S.cats : [];
  const notes = new Map(); // "t|<task>||dw" -> text
  for (const r of noteRows) notes.set(r.key, r.body);
  const data = {
    S,
    notes,
    rev: rows[0].rev,
    syncedAt: rows[0].updated_at,
    tz: env.TIMEZONE || "Asia/Manila",
  };
  cache = { at: now, data };
  return data;
}

export function resetCache() {
  cache = null;
}

// ---- dates (the app stores dates as local YYYY-MM-DD) ----
export function todayStr(tz, now = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(now));
}
export function addDays(dateStr, n) {
  const d = new Date(dateStr + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const weekdayIdx = (dateStr) => (new Date(dateStr + "T00:00:00Z").getUTCDay() + 6) % 7; // Mon = 0
const dayDiff = (a, b) => Math.round((new Date(b + "T00:00:00Z") - new Date(a + "T00:00:00Z")) / 864e5);

// ---- same rules as the app ----
export const subDone = (u) => !!u.td; // the physical action never counts
export const scopeDone = (s) => (s.subs || []).length > 0 && s.subs.every(subDone);
export const scopePct = (s) => {
  const n = (s.subs || []).length;
  return n ? Math.round(((s.subs.filter(subDone).length) / n) * 100) : 0;
};
export const taskPct = (t) => {
  const subs = (t.scopes || []).flatMap((s) => s.subs || []);
  return subs.length ? Math.round((subs.filter(subDone).length / subs.length) * 100) : 0;
};
export const daysUntouched = (t, now = Date.now()) =>
  t.touched ? Math.max(0, Math.floor((now - t.touched) / 864e5)) : null;
export const activeScope = (t) => (t.scopes || []).find((s) => s.id === t.active && !scopeDone(s)) || null;

export function habitDue(h, dateStr) {
  const rep = h.rep || "days";
  if (rep === "daily") return true;
  if (rep === "every") {
    const start = h.start || dateStr;
    const d = dayDiff(start, dateStr);
    return d >= 0 && d % Math.max(1, h.every || 1) === 0;
  }
  return (h.days || [0, 1, 2, 3, 4, 5, 6]).includes(weekdayIdx(dateStr));
}
export const habitDone = (S, h, dateStr) => !!(S.log[dateStr] && S.log[dateStr][h.id]);

export function habitStreak(S, h, today) {
  let streak = 0;
  for (let i = 0; i < 365; i++) {
    const d = addDays(today, -i);
    if (!habitDue(h, d)) continue;
    if (habitDone(S, h, d)) streak++;
    else if (i === 0) continue; // today is still open
    else break;
  }
  return streak;
}

const WD = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export function scheduleText(h) {
  const rep = h.rep || "days";
  if (rep === "daily") return "every day";
  if (rep === "every") return `every ${Math.max(1, h.every || 1)} days`;
  const days = (h.days || []).slice().sort();
  return days.length === 7 ? "every day" : days.map((i) => WD[i]).join(", ") || "no days set";
}

// ---- notes: key = <kind>|<id>|<sub id>|<field>, kind t = task, s = scope, u = actionable ----
export const noteKey = (kind, id, sub, field) => `${kind}|${id}|${sub || ""}|${field}`;
export function fields(notes, kind, id, sub) {
  return {
    doneWhen: (notes.get(noteKey(kind, id, sub, "dw")) || "").trim(),
    notes: (notes.get(noteKey(kind, id, sub, "note")) || "").trim(),
  };
}

export function findCategory(S, t) {
  return S.cats.find((c) => c.id === t.cat) || null;
}
export const priorityOf = (t) => (["high", "med", "low"].includes(t.pri) ? t.pri : "med");
export const PRI_LABEL = { high: "High", med: "Medium", low: "Low" };
export const closedCap = (S) => +S.nt?.f?.hyg?.cap || 8;

// Find a task by exact id, exact name, or name that contains the text.
export function findTask(S, query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return { error: "Give a task id or part of its name." };
  const byId = S.tasks.find((t) => String(t.id).toLowerCase() === q);
  if (byId) return { task: byId };
  const exact = S.tasks.filter((t) => (t.name || "").toLowerCase() === q);
  if (exact.length === 1) return { task: exact[0] };
  const part = S.tasks.filter((t) => (t.name || "").toLowerCase().includes(q));
  if (part.length === 1) return { task: part[0] };
  if (part.length > 1 || exact.length > 1) {
    const list = (exact.length ? exact : part).slice(0, 8);
    return { error: `More than one task matches "${query}": ` + list.map((t) => `${t.name} (id ${t.id})`).join("; ") };
  }
  return { error: `No task matches "${query}".` };
}
