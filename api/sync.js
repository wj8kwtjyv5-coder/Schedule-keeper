/**
 * GET  /api/sync                                  full saved state (widget, restore)
 * POST /api/sync                                  save full state from the app
 * POST /api/sync?action=completeNext              tick today's next task (Back Tap, Shortcuts)
 * POST /api/sync?action=complete&taskId=ID
 * POST /api/sync?action=toggleHabit&habitId=ID
 *
 * Ticks also go into the inbox: the app owns the state, so a change made
 * elsewhere only sticks once the app has picked it up from there.
 */
import { handle, db, KEYS, body, localToday } from "../lib/server.js";
import { addToInbox } from "./inbox.js";

export default handle(async (req, res) => {
  const kv = db();
  if (req.method === "GET") return res.status(200).json((await kv.get(KEYS.state)) || {});
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const { action, taskId, habitId } = req.query || {};
  if (!action) {
    const state = body(req);
    if (!Array.isArray(state.tasks)) return res.status(400).json({ error: "Not an app state" });
    await kv.set(KEYS.state, state);
    return res.status(200).json({ ok: true });
  }

  const state = (await kv.get(KEYS.state)) || {}, today = localToday(state.tz);
  if (action === "complete" || action === "completeNext") {
    const t = action === "complete" ? (state.tasks || []).find(t => t.id === taskId)
      : (state.tasks || []).filter(t => t.date === today && !t.completed && t.category !== "work").sort((a, b) => (a.time || "99").localeCompare(b.time || "99"))[0];
    if (!t) return res.status(200).json({ ok: false, message: action === "complete" ? "Task not found" : "No tasks left today 🎉" });
    await addToInbox([{ type: "done", taskId: t.id }]);
    return res.status(200).json({ ok: true, task: t.title });
  }
  if (action === "toggleHabit") {
    const h = (state.habits || []).find(h => h.id === habitId);
    if (!h) return res.status(200).json({ ok: false, message: "Habit not found" });
    const on = !state.habitLogs?.[`${h.id}_${today}`];
    await addToInbox([{ type: "habit", habitId: h.id, date: today, on }]);
    return res.status(200).json({ ok: true, done: on, habit: h.title });
  }
  return res.status(400).json({ error: "Unknown action" });
});
