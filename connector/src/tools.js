import {
  loadSnapshot, todayStr, addDays, subDone, scopeDone, scopePct, taskPct, daysUntouched, activeScope,
  habitDue, habitDone, habitStreak, scheduleText, fields, findCategory, priorityOf, PRI_LABEL, closedCap, findTask,
} from "./model.js";
import { writeTools } from "./write.js";

const MAX_CHARS = 60_000;
const clip = (s) => (s.length > MAX_CHARS ? s.slice(0, MAX_CHARS) + "\n\n[Output cut: too long. Ask for one task or a smaller list.]" : s);
const box = (done) => (done ? "[x]" : "[ ]");
const quote = (label, text) =>
  text ? (text.includes("\n") ? `${label}:\n${text.split("\n").map((l) => "  > " + l).join("\n")}` : `${label}: ${text}`) : "";

function footer(snap) {
  const when = snap.syncedAt ? new Date(snap.syncedAt).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "unknown";
  return `\n---\nCloud copy last saved: ${when}. Edits made in the last few seconds on a device may not show yet.`;
}

function taskHeader(snap, t) {
  const { S } = snap;
  const cat = findCategory(S, t);
  const age = daysUntouched(t);
  const parts = [
    `list: ${t.list}`,
    `priority: ${PRI_LABEL[priorityOf(t)]}`,
    cat ? `category: ${cat.name}` : null,
    `progress: ${taskPct(t)}%`,
    age !== null ? `untouched: ${age} day${age === 1 ? "" : "s"}` : null,
    `id: ${t.id}`,
  ].filter(Boolean);
  return `${t.name}\n${parts.join(" | ")}`;
}

function taskDetail(snap, t) {
  const { notes } = snap;
  const out = [`# ${taskHeader(snap, t)}`];
  const tf = fields(notes, "t", t.id, "");
  if (tf.doneWhen) out.push(quote("Done when", tf.doneWhen));
  if (tf.notes) out.push(quote("Notes", tf.notes));
  const active = activeScope(t);
  if (!(t.scopes || []).length) out.push("\nNo scopes yet (this task is not broken down).");
  for (const s of t.scopes || []) {
    const state = scopeDone(s) ? "complete" : active && active.id === s.id ? "ACTIVE" : "backlog";
    out.push(`\n## Scope: ${s.name} (${state}, ${scopePct(s)}%)`);
    const sf = fields(notes, "s", s.id, "");
    if (sf.doneWhen) out.push(quote("Done when", sf.doneWhen));
    if (sf.notes) out.push(quote("Notes", sf.notes));
    if (!(s.subs || []).length) out.push("(no actionables)");
    for (const u of s.subs || []) {
      const act = u.a ? ` | physical action: ${u.a} ${u.ad ? "(done)" : "(not done)"}` : "";
      out.push(`- ${box(subDone(u))} ${u.t}${act}`);
      const uf = fields(notes, "u", s.id, u.id);
      if (uf.doneWhen) out.push("  " + quote("Done when", uf.doneWhen).replace(/\n/g, "\n  "));
      if (uf.notes) out.push("  " + quote("Notes", uf.notes).replace(/\n/g, "\n  "));
    }
  }
  return out.join("\n");
}

const tools = [
  {
    name: "get_overview",
    title: "Overview of the productivity app",
    description:
      "Start here. Shows the Closed list (fixed size), the Open list size, the active task, today's focus plan and how many habits are done today. Read-only.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run(snap) {
      const { S, tz } = snap;
      const today = todayStr(tz);
      const closed = S.tasks.filter((t) => t.list === "closed");
      const open = S.tasks.filter((t) => t.list === "open");
      const cur = S.tasks.find((t) => t.id === S.cur && t.list === "closed");
      const out = [`# Overview for ${today} (${tz})`];
      out.push(`Closed list: ${closed.length}/${closedCap(S)} tasks | Open list: ${open.length} tasks | Archived: ${S.tasks.filter((t) => t.list === "archived").length}`);
      if (cur) {
        const sc = activeScope(cur);
        out.push(`Active task: ${cur.name} (${taskPct(cur)}%)${sc ? `, active scope: ${sc.name}` : ""}`);
      } else out.push("Active task: none chosen");
      const due = S.habits.filter((h) => habitDue(h, today));
      out.push(`Habits today: ${due.filter((h) => habitDone(S, h, today)).length} of ${due.length} done`);
      const plan = S.plan && S.plan.date === today ? S.plan : null;
      if (plan && (plan.focus || []).length) {
        out.push("Today's focus (up to three tasks):");
        for (const f of plan.focus) {
          const t = S.tasks.find((x) => x.id === f.taskId);
          out.push(`- ${box(f.done)} ${t ? t.name : "(task removed)"} | estimate ${f.est || 0} min, tracked ${f.act || 0} min${f.start ? `, starts ${f.start}` : ""}`);
        }
      } else out.push("Today's focus: not planned yet");
      const stale = closed.filter((t) => (daysUntouched(t) ?? 0) >= 21);
      if (stale.length) out.push(`Untouched for 21+ days: ${stale.map((t) => t.name).join(", ")}`);
      return out.join("\n");
    },
  },
  {
    name: "get_active_task",
    title: "The task being worked on now",
    description:
      "Returns the active task from the Closed list with its scopes, actionables, physical actions, 'Done when' and notes. Use this when the person wants to brainstorm or review what they are working on now.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run(snap) {
      const { S } = snap;
      const cur = S.tasks.find((t) => t.id === S.cur && t.list === "closed");
      if (!cur) return "No active task is chosen. Use list_tasks with list=closed to see the candidates.";
      return taskDetail(snap, cur);
    },
  },
  {
    name: "list_tasks",
    title: "List tasks",
    description:
      "Lists tasks with priority, category, progress and days untouched. Default: Closed and Open lists. Use get_task for the full detail of one task.",
    inputSchema: {
      type: "object",
      properties: {
        list: { type: "string", enum: ["closed", "open", "archived", "all"], description: "Which list. Default: closed and open." },
        category: { type: "string", description: "Only tasks in this category name (for example Business)." },
        priority: { type: "string", enum: ["high", "med", "low"] },
      },
      additionalProperties: false,
    },
    async run(snap, args) {
      const { S } = snap;
      let ts = S.tasks.filter((t) =>
        !args.list ? t.list === "closed" || t.list === "open" : args.list === "all" ? true : t.list === args.list);
      if (args.priority) ts = ts.filter((t) => priorityOf(t) === args.priority);
      if (args.category) {
        const q = String(args.category).toLowerCase();
        ts = ts.filter((t) => (findCategory(S, t)?.name || "").toLowerCase() === q);
      }
      if (!ts.length) return "No tasks match." + footer(snap);
      const rank = { high: 0, med: 1, low: 2 };
      ts.sort((a, b) => (a.list === b.list ? 0 : a.list === "closed" ? -1 : 1) || rank[priorityOf(a)] - rank[priorityOf(b)]);
      const lines = ts.map((t) => {
        const cat = findCategory(S, t);
        const age = daysUntouched(t);
        return `- ${t.name} | ${t.list} | ${PRI_LABEL[priorityOf(t)]}${cat ? " | " + cat.name : ""} | ${taskPct(t)}% | ${(t.scopes || []).length} scope(s)${age !== null ? ` | untouched ${age}d` : ""} | id: ${t.id}`;
      });
      return clip(`# Tasks (${ts.length})\n${lines.join("\n")}${footer(snap)}`);
    },
  },
  {
    name: "get_task",
    title: "Full detail of one task",
    description:
      "Returns one task with all scopes, actionables, physical actions, 'Done when' and notes. Pass the task id or part of its name.",
    inputSchema: {
      type: "object",
      properties: { task: { type: "string", description: "Task id, or part of the task name." } },
      required: ["task"],
      additionalProperties: false,
    },
    async run(snap, args) {
      const r = findTask(snap.S, args.task);
      if (r.error) return r.error;
      return clip(taskDetail(snap, r.task) + footer(snap));
    },
  },
  {
    name: "get_today",
    title: "Today: habits and focus plan",
    description:
      "Shows today's habits (done or not, streak) and the focus plan with estimates, tracked time and interruptions.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run(snap) {
      const { S, tz } = snap;
      const today = todayStr(tz);
      const out = [`# Today, ${today}`, "\n## Habits"];
      const due = S.habits.filter((h) => habitDue(h, today));
      if (!due.length) out.push("No habits are due today.");
      for (const h of due) out.push(`- ${box(habitDone(S, h, today))} ${h.name} | streak: ${habitStreak(S, h, today)} day(s)`);
      out.push("\n## Focus plan");
      const plan = S.plan && S.plan.date === today ? S.plan : null;
      if (!plan || !(plan.focus || []).length) out.push("Not planned yet.");
      else
        for (const f of plan.focus) {
          const t = S.tasks.find((x) => x.id === f.taskId);
          out.push(`- ${box(f.done)} ${t ? t.name : "(task removed)"} | estimate ${f.est || 0} min | tracked ${f.act || 0} min${f.start ? " | starts " + f.start : ""}`);
        }
      if (plan && (plan.ints || []).length) {
        out.push("\n## Interruptions today");
        for (const i of plan.ints) out.push(`- ${i.t || ""} ${i.x} (${i.m || 0} min)`);
      }
      return out.join("\n") + footer(snap);
    },
  },
  {
    name: "get_habits",
    title: "Habit history",
    description:
      "Shows each habit's schedule, completion over the last N days (default 7, max 60), current streak and today's status.",
    inputSchema: {
      type: "object",
      properties: { days: { type: "integer", minimum: 1, maximum: 60, description: "How many days back. Default 7." } },
      additionalProperties: false,
    },
    async run(snap, args) {
      const { S, tz } = snap;
      const n = Math.min(60, Math.max(1, parseInt(args.days, 10) || 7));
      const today = todayStr(tz);
      const out = [`# Habits, last ${n} days (to ${today})`];
      if (!S.habits.length) out.push("No habits yet.");
      for (const h of S.habits) {
        let dueN = 0, doneN = 0;
        const cells = [];
        for (let i = n - 1; i >= 0; i--) {
          const d = addDays(today, -i);
          if (!habitDue(h, d)) { cells.push("-"); continue; }
          dueN++;
          if (habitDone(S, h, d)) { doneN++; cells.push("x"); } else cells.push(i === 0 ? "?" : "o");
        }
        out.push(`- ${h.name} | ${scheduleText(h)} | ${doneN}/${dueN} done | streak ${habitStreak(S, h, today)} | oldest to today: ${cells.join("")}`);
        if (h.note) out.push(`  note: ${h.note}`);
      }
      out.push("\nKey: x done, o missed, ? today (still open), - not scheduled.");
      return clip(out.join("\n") + footer(snap));
    },
  },
  {
    name: "search",
    title: "Search tasks and notes",
    description:
      "Searches task names, scope names, actionables, physical actions, 'Done when' and notes for a text. Returns up to 25 matches with their location.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", minLength: 2, description: "Text to look for (not case sensitive)." } },
      required: ["query"],
      additionalProperties: false,
    },
    async run(snap, args) {
      const q = String(args.query || "").trim().toLowerCase();
      if (q.length < 2) return "Give at least 2 characters.";
      const hits = [];
      const test = (text, where) => { if (text && String(text).toLowerCase().includes(q)) hits.push(`- ${where}: ${String(text).replace(/\s+/g, " ").slice(0, 160)}`); };
      for (const t of snap.S.tasks) {
        test(t.name, `Task "${t.name}"`);
        const tf = fields(snap.notes, "t", t.id, "");
        test(tf.doneWhen, `Task "${t.name}" > Done when`);
        test(tf.notes, `Task "${t.name}" > Notes`);
        for (const s of t.scopes || []) {
          const w = `Task "${t.name}" > Scope "${s.name}"`;
          test(s.name, w);
          const sf = fields(snap.notes, "s", s.id, "");
          test(sf.doneWhen, `${w} > Done when`);
          test(sf.notes, `${w} > Notes`);
          for (const u of s.subs || []) {
            const uw = `${w} > Actionable "${u.t}"`;
            test(u.t, uw);
            test(u.a, `${uw} > physical action`);
            const uf = fields(snap.notes, "u", s.id, u.id);
            test(uf.doneWhen, `${uw} > Done when`);
            test(uf.notes, `${uw} > Notes`);
          }
        }
      }
      if (!hits.length) return `No matches for "${args.query}".`;
      const shown = hits.slice(0, 25);
      return `# ${hits.length} match(es) for "${args.query}"${hits.length > 25 ? " (showing 25)" : ""}\n${shown.join("\n")}${footer(snap)}`;
    },
  },
];

const writesOn = (env) => env.ALLOW_WRITES === "true";
const enabled = (env) => (writesOn(env) ? [...tools, ...writeTools] : tools);

export const toolList = (env) =>
  enabled(env).map(({ run, write, overwrites, ...def }) => ({
    ...def,
    annotations: { title: def.title, readOnlyHint: !write, destructiveHint: !!overwrites, idempotentHint: !write, openWorldHint: false },
  }));

export async function callTool(env, name, args) {
  const tool = enabled(env).find((t) => t.name === name);
  if (!tool) return null;
  if (tool.write) return tool.run(env, args || {});
  const snap = await loadSnapshot(env);
  return tool.run(snap, args || {});
}
