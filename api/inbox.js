/**
 * Things that happened outside the app, waiting for it to pick them up.
 *   POST {items:[…], busy:[…]}   from the Scriptable script (Reminders + Calendar)
 *   POST ?add=Buy+milk           one-off task, handy for a Siri shortcut
 *   POST {ack:[ids]}             the app has applied these
 *   GET                          {items, busy, health}
 */
import { randomUUID } from "node:crypto";
import { handle, db, KEYS, body, localToday } from "../lib/server.js";
import { cleanChanges } from "../planner.js";

const DATE = /^\d{4}-\d{2}-\d{2}$/, TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const str = (v, n = 200) => (typeof v === "string" ? v.trim().slice(0, n) : "");

export function cleanItem(i) {
  const at = Number(i?.at) || Date.now();
  if (i?.type === "done" && str(i.taskId)) return { type: "done", taskId: str(i.taskId), at };
  if (i?.type === "habit" && str(i.habitId) && DATE.test(i.date)) return { type: "habit", habitId: str(i.habitId), date: i.date, on: !!i.on, at };
  if (i?.type === "task" && str(i.title)) return { type: "task", taskId: str(i.taskId) || `x-${randomUUID()}`, title: str(i.title), date: DATE.test(i.date) ? i.date : null, time: TIME.test(i.time) ? i.time : "", notes: str(i.notes, 1000), completed: !!i.completed, at };
  if (i?.type === "suggest") { const changes = cleanChanges(i.changes); if (changes.length) return { type: "suggest", message: str(i.message, 2000), changes, at }; }
  return null;
}

/** Queue items, and mirror them into the saved state so the widget doesn't report them again. */
export async function addToInbox(raw) {
  const items = raw.map(cleanItem).filter(Boolean).slice(0, 200);
  if (!items.length) return 0;
  const kv = db(), state = await kv.get(KEYS.state), today = localToday(state?.tz);
  for (const i of items) if (i.type === "task" && !i.date) i.date = today;
  await kv.hset(KEYS.inbox, Object.fromEntries(items.map(i => [randomUUID(), i])));
  if (state?.tasks) {
    for (const i of items) {
      const t = state.tasks.find(t => t.id === i.taskId);
      if (i.type === "done" && t) Object.assign(t, { completed: true, completedAt: i.at });
      if (i.type === "task" && !t) state.tasks.push({ id: i.taskId, title: i.title, date: i.date, time: i.time, notes: i.notes, category: "other", completed: i.completed });
      if (i.type === "habit") state.habitLogs = { ...state.habitLogs, [`${i.habitId}_${i.date}`]: i.on };
    }
    await kv.set(KEYS.state, state);
  }
  return items.length;
}

export default handle(async (req, res) => {
  const kv = db();
  if (req.method === "GET") {
    const [items, busy, health] = await Promise.all([kv.hgetall(KEYS.inbox), kv.get(KEYS.busy), kv.hgetall(KEYS.health)]);
    return res.status(200).json({ items: Object.entries(items || {}).map(([id, v]) => ({ id, ...v })).sort((a, b) => a.at - b.at), busy: busy || null, health: health || {} });
  }
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const b = body(req), out = { ok: true };
  if (req.query?.add) out.added = await addToInbox([{ type: "task", title: String(req.query.add), date: req.query.date, time: req.query.time }]);
  if (Array.isArray(b.items)) out.added = await addToInbox(b.items);
  if (Array.isArray(b.ack) && b.ack.length) out.acked = await kv.hdel(KEYS.inbox, ...b.ack.map(String).slice(0, 500));
  if (Array.isArray(b.busy)) await kv.set(KEYS.busy, { at: Date.now(), events: b.busy.filter(e => DATE.test(e?.date) && TIME.test(e.start) && TIME.test(e.end) && e.end > e.start).slice(0, 200).map(e => ({ date: e.date, start: e.start, end: e.end, title: str(e.title, 80) })) });
  return res.status(200).json(out);
});
