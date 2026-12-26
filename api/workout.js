/**
 * ScheduleKeeper Workout API (Vercel)
 * - GET  /api/workout                    → returns last 30 days of workout data
 * - GET  /api/workout?add=1&wt=...       → ingests ONE workout from query params
 *   (single "Get Contents of URL" action in an iOS Shortcuts automation —
 *    runs fully in the background, never opens the app)
 * - POST /api/workout {workouts:[...]}   → merges a batch
 *
 * All ingest paths dedup by workout start timestamp.
 * Needs the app key like every other endpoint (?k=… works in a Shortcut URL).
 */

import { handle, db, KEYS, body } from "../lib/server.js";

const DAYS = 30;
const fresh = w => w.start >= new Date(Date.now() - DAYS * 864e5).toISOString();
const num = v => { const n = parseFloat(String(v ?? "").replace(/,(?=\d{3}\b)/g, "").replace(",", ".")); return Number.isFinite(n) ? n : null; };
// Shortcuts sends durations as "45", "45:12" or "1:02:10"
const minutes = v => { const p = String(v ?? "").split(":").map(Number); return p.length > 1 && p.every(Number.isFinite) ? Math.round(p.length === 3 ? p[0] * 60 + p[1] + p[2] / 60 : p[0] + p[1] / 60) : num(v); };
const when = v => { const d = v ? new Date(v) : new Date(); return isNaN(d) ? new Date().toISOString() : d.toISOString(); };

async function merge(incoming) {
  const kv = db(), byStart = new Map(((await kv.get(KEYS.workouts)) || []).map(w => [w.start, w]));
  let merged = 0;
  for (const w of incoming) if (w?.start && !byStart.has(w.start)) { byStart.set(w.start, w); merged++; }
  const all = [...byStart.values()].filter(fresh).sort((a, b) => b.start.localeCompare(a.start));
  await kv.set(KEYS.workouts, all);
  return { ok: true, merged, total: all.length };
}

export default handle(async (req, res) => {
  const q = req.query || {};
  if (req.method === "GET" && q.add === "1") {
    if (!q.wt) return res.status(400).json({ error: "wt required" });
    const start = when(q.wstart);
    return res.status(200).json(await merge([{ type: String(q.wt).slice(0, 80), duration: minutes(q.wd), calories: num(q.wcal), distance: num(q.wdist), avgHR: num(q.whr), start, end: q.wend ? when(q.wend) : start }]));
  }
  if (req.method === "GET") return res.status(200).json(((await db().get(KEYS.workouts)) || []).filter(fresh));
  if (req.method === "POST") return res.status(200).json(await merge(Array.isArray(body(req).workouts) ? body(req).workouts : []));
  return res.status(405).json({ error: "Method not allowed" });
});
