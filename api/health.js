/**
 * POST /api/health   daily Apple Health totals from a Shortcut.
 * Body: {"data": "date: 2027-01-04\nsteps: 8432\nmove: 512\n…"} or the same as JSON fields.
 * One entry per day; later readings update earlier ones. Kept for 60 days.
 */
import { handle, db, KEYS, body, localToday } from "../lib/server.js";
import { parseHealthText } from "../planner.js";

export default handle(async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const b = body(req), { date, ...h } = parseHealthText(b.data ?? b);
  if (!Object.keys(h).length) return res.status(400).json({ error: "No readings found. Expected lines like 'steps: 8432'." });
  const kv = db(), state = date ? null : await kv.get(KEYS.state), day = date || localToday(state?.tz);
  const days = (await kv.hgetall(KEYS.health)) || {};
  await kv.hset(KEYS.health, { [day]: { ...days[day], ...h, at: Date.now() } });
  const old = Object.keys(days).filter(d => d < new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10));
  if (old.length) await kv.hdel(KEYS.health, ...old);
  return res.status(200).json({ ok: true, date: day, saved: h });
});
