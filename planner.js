// Scheduling + Apple Health parsing. Pure functions, no DOM: used by the app,
// by the API (health ingest) and by tests/planner.test.mjs.

const pad2 = n => String(n).padStart(2, "0");
export const isoDate = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
export const parseDate = s => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
export const addDaysISO = (s, n) => { const d = parseDate(s); d.setDate(d.getDate() + n); return isoDate(d); };
export const toMins = t => { if (!t) return null; const [h, m] = t.split(":").map(Number); return h * 60 + m; };
export const toHHMM = m => `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
export const weekOf = date => {
  const d = parseDate(date), mon = addDaysISO(date, -((d.getDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => addDaysISO(mon, i));
};
const round5 = m => Math.ceil(m / 5) * 5;

// Editable in More → Work hours. Keys are JS weekdays (0 = Sunday).
export const DEFAULT_WORK = { 1: ["08:00", "17:00"], 2: ["08:00", "16:00"], 3: ["08:00", "17:00"], 4: ["08:00", "16:00"], 5: ["08:00", "14:00"] };

const CAT_MINS = { game: 120, football: 75, run: 40, bike: 45, gym: 60, swim: 45, pilates: 30, recovery: 30, sauna: 20, redlight: 15, project: 60, work: 60, other: 30 };
export function taskMinutes(t) {
  if (t.duration > 0) return Math.round(t.duration);
  const s = t.title || "";
  const h = s.match(/(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hours?)\b/i), m = s.match(/(\d+)\s*(?:min|mins|minutes)\b/i);
  if (h) return Math.round(parseFloat(h[1]) * 60) + (m ? +m[1] : 0);
  if (m) return +m[1];
  return CAT_MINS[t.category] || 30;
}

const isWorkMarker = t => t.category === "work" && /^work( ends)?$/i.test((t.title || "").trim());
const workHours = settings => settings?.workHours || DEFAULT_WORK;

// Everything that occupies time on a date: work, timed tasks, calendar events
export function busyBlocks({ tasks = [], busy = [], settings = {} }, date, ignoreId) {
  const out = [];
  const wh = workHours(settings)[parseDate(date).getDay()];
  if (wh) out.push({ start: toMins(wh[0]), end: toMins(wh[1]), title: "Work" });
  for (const t of tasks) {
    if (t.date !== date || !t.time || (ignoreId != null && t.id === ignoreId) || isWorkMarker(t)) continue;
    const start = toMins(t.time);
    out.push({ start, end: start + taskMinutes(t), title: t.title, id: t.id });
  }
  for (const b of busy) if (b.date === date) out.push({ start: toMins(b.start), end: toMins(b.end), title: b.title || "Calendar event", calendar: true });
  return out.filter(b => b.end > b.start).sort((a, b) => a.start - b.start);
}

export function conflictsFor(ctx, { date, time, duration }, ignoreId) {
  const s = toMins(time), e = s + (duration || 30);
  return busyBlocks(ctx, date, ignoreId).filter(b => b.start < e && s < b.end).map(b => b.title);
}

const BUFFER = 15;
// Free gaps between waking and an hour before bed, with a buffer around everything
export function freeSlots(ctx, date, { now = new Date(), min = 30 } = {}) {
  const c = ctx.settings?.constraints || {}, today = isoDate(now);
  if (date < today) return [];
  let cur = toMins(c.wake || "05:00") + 30;
  let end = toMins(c.bed || "21:00"); if (end < 12 * 60) end = 24 * 60; // bed after midnight
  end -= 60;
  if (date === today) cur = Math.max(cur, round5(now.getHours() * 60 + now.getMinutes() + 10));
  const slots = [];
  for (const b of busyBlocks(ctx, date)) {
    if (b.start - BUFFER - cur >= min) slots.push({ start: cur, end: Math.min(b.start - BUFFER, end) });
    cur = Math.max(cur, b.end + BUFFER);
  }
  if (end - cur >= min) slots.push({ start: cur, end });
  return slots.map(s => ({ start: round5(s.start), end: Math.floor(s.end / 5) * 5 })).filter(s => s.end - s.start >= min);
}

const TRAINING = ["run", "football", "gym", "swim", "bike", "pilates", "recovery", "sauna", "redlight"];
const HARD = new Set(["game", "football", "run", "gym"]);
const SESSION = new Set(["game", "football", "run", "gym", "swim", "bike", "pilates"]);
const MORNING = [5 * 60, 8 * 60], EVENING = [17 * 60, 20 * 60 + 30], DAY = [9 * 60, 17 * 60];
const PREFER = { football: [EVENING], sauna: [EVENING, MORNING], recovery: [EVENING, MORNING] };
const TITLE = { run: "Run", football: "Football session", gym: "Gym", swim: "Swim", bike: "Bike easy", pilates: "Pilates", recovery: "Recovery: walk + mobility", sauna: "Sauna", redlight: "Red light" };

function fit(slots, mins, windows) {
  for (const [a, b] of [...windows, [0, 1440]]) for (const s of slots) {
    const start = Math.max(s.start, a);
    if (start + mins <= Math.min(s.end, b)) return start;
  }
  return null;
}

export function projectStats(p, tasks, today = isoDate(new Date())) {
  const mine = tasks.filter(t => t.projectId === p.id), wk = new Set(weekOf(today));
  const sum = f => mine.filter(f).reduce((a, t) => a + taskMinutes(t), 0);
  const doneMins = sum(t => t.completed);
  const r = { doneMins, weekDone: sum(t => t.completed && wk.has(t.date)), weekPlanned: sum(t => !t.completed && wk.has(t.date) && t.date >= today), daysLeft: null, needPerWeek: null };
  if (p.deadline) r.daysLeft = Math.round((parseDate(p.deadline) - parseDate(today)) / 864e5);
  if (p.deadline && p.totalHours > 0 && r.daysLeft > 0) r.needPerWeek = Math.max(0, p.totalHours - doneMins / 60) / Math.max(1, r.daysLeft / 7);
  return r;
}

/**
 * Fill one Mon–Sun week: outstanding training targets first, then project time,
 * only into time that is genuinely free. Anything that doesn't fit is reported
 * in `notes`, never squeezed in.
 */
export function planWeek(ctx, { from, now = new Date(), recovery = null } = {}) {
  const today = isoDate(now), week = weekOf(from || today), days = week.filter(d => d >= today);
  const { settings = {}, projects = [] } = ctx;
  const added = [], notes = [], all = () => ({ ...ctx, tasks: [...(ctx.tasks || []), ...added] });
  const on = d => all().tasks.filter(t => t.date === d && (d > today || t.completed || !t.time || toMins(t.time) + 60 >= now.getHours() * 60 + now.getMinutes()));
  const isGame = d => all().tasks.some(t => t.date === d && t.category === "game");
  const put = (d, start, t) => added.push({ ...t, date: d, time: toHHMM(start) });

  for (const cat of TRAINING) {
    const target = settings.weekTargets?.[cat] || 0; if (!target) continue;
    const have = (ctx.tasks || []).filter(t => week.includes(t.date) && t.category === cat && (t.completed || t.date >= today)).length;
    let need = target - have; if (need <= 0) continue;
    const want = need, mins = CAT_MINS[cat];
    const ranked = [...days].sort((a, b) => on(a).filter(t => SESSION.has(t.category)).length - on(b).filter(t => SESSION.has(t.category)).length || a.localeCompare(b));
    for (const d of ranked) {
      if (need <= 0) break;
      const here = on(d);
      if (here.some(t => t.category === cat)) continue;
      if (SESSION.has(cat)) {
        const cap = d === today && recovery != null && recovery < 34 ? 1 : 2;
        if (here.filter(t => SESSION.has(t.category)).length >= cap) continue;
      }
      if (HARD.has(cat)) {
        if (isGame(d) || isGame(addDaysISO(d, 1))) continue;                       // fresh legs for matches
        if (d === today && recovery != null && recovery < 34) continue;             // low recovery: nothing hard
        const hardDays = new Set(week.filter(x => on(x).some(t => HARD.has(t.category))));
        if (!hardDays.has(d) && hardDays.size >= 6) continue;                       // always one easier day
      }
      const start = fit(freeSlots(all(), d, { now, min: Math.min(30, mins) }), mins, PREFER[cat] || [MORNING, EVENING]);
      if (start == null) continue;
      put(d, start, { title: `${TITLE[cat]} ${mins}min`, category: cat, duration: mins, notes: "" });
      need--;
    }
    if (need > 0) notes.push(`${need} of ${want} ${TITLE[cat].toLowerCase().replace(/ session.*|:.*| easy/, "")} session${want > 1 ? "s" : ""} won't fit without overloading you.`);
  }

  const freeAtStart = Object.fromEntries(days.map(d => [d, freeSlots(all(), d, { now }).reduce((a, s) => a + s.end - s.start, 0)]));
  const used = Object.fromEntries(days.map(d => [d, on(d).filter(t => t.category === "project" && !added.includes(t) && !t.completed).reduce((a, t) => a + taskMinutes(t), 0)]));
  const dayCap = d => Math.min(workHours(settings)[parseDate(d).getDay()] ? 120 : 180, used[d] + freeAtStart[d] * 0.7);
  const active = projects.filter(p => !p.done && !(p.deadline && p.deadline < today)).sort((a, b) => (a.deadline || "9999").localeCompare(b.deadline || "9999"));
  for (const p of active) {
    const st = projectStats(p, ctx.tasks || [], today);
    const perWeek = p.hoursPerWeek > 0 ? +p.hoursPerWeek : (st.needPerWeek || 0);
    if (p.hoursPerWeek > 0 && st.needPerWeek > p.hoursPerWeek + 0.25)
      notes.push(`${p.title}: at ${p.hoursPerWeek}h a week you'd miss ${p.deadline}. It needs about ${st.needPerWeek.toFixed(1)}h a week.`);
    const have = (ctx.tasks || []).filter(t => t.projectId === p.id && week.includes(t.date) && (t.completed || t.date >= today)).reduce((a, t) => a + taskMinutes(t), 0);
    let need = Math.round(perWeek * 60) - have; const want = need;
    const chunk = Math.max(30, p.sessionMins || 60);
    const windows = p.prefer === "morning" ? [MORNING] : p.prefer === "evening" ? [EVENING] : [DAY, EVENING];
    for (let pass = 0; pass < 2 && need >= 30; pass++) for (const d of days) {
      if (need < 30) break;
      if (settings.freeDay != null && parseDate(d).getDay() === settings.freeDay) continue;
      if (p.deadline && d > p.deadline) continue;
      const mins = Math.min(chunk, Math.floor(need / 5) * 5, Math.floor((dayCap(d) - used[d]) / 5) * 5);
      if (mins < 30) continue;
      const start = fit(freeSlots(all(), d, { now }), mins, windows);
      if (start == null) continue;
      put(d, start, { title: p.title, category: "project", projectId: p.id, duration: mins, notes: "" });
      used[d] += mins; need -= mins;
    }
    if (need >= 30) notes.push(`${p.title}: ${((want - need) / 60).toFixed(1)}h of ${(want / 60).toFixed(1)}h fits. Trim something or extend the deadline.`);
  }
  return { tasks: added.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)), notes };
}

// ── Apple Health text from a Shortcut ─────────────────────────
// Lines of "name: value"; units, thousands commas and unknown lines are tolerated.
const HEALTH_KEYS = [
  [/^date$/, "date"], [/^steps?$/, "steps"], [/^(move|active( energy| calories)?|energy|calories)$/, "activeKcal"],
  [/^(exercise|exercise (minutes|time))$/, "exerciseMin"], [/^(stand|stand (hours|time))$/, "standHrs"],
  [/^(rhr|resting( heart rate| hr))$/, "restingHR"], [/^(hrv|heart rate variability)$/, "hrv"], [/^(vo2 ?max|cardio fitness)$/, "vo2max"],
  [/^(bed|bedtime|sleep start)$/, "bed"], [/^(wake|wake ?time|sleep end)$/, "wake"],
];
const RANGE = { steps: [0, 120000], activeKcal: [0, 10000], exerciseMin: [0, 1440], standHrs: [0, 24], restingHR: [25, 150], hrv: [1, 300], vo2max: [10, 100] };
function clock(v) {
  const m = v.match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap])?\.?m?/i); if (!m) return null;
  let h = +m[1]; const ap = (m[3] || "").toLowerCase();
  if (ap === "p" && h < 12) h += 12; if (ap === "a" && h === 12) h = 0;
  return h < 24 && +m[2] < 60 ? `${pad2(h)}:${m[2]}` : null;
}
export function parseHealthText(input) {
  const text = typeof input === "string" ? input : Object.entries(input || {}).map(([k, v]) => `${k}: ${v}`).join("\n");
  const out = {};
  for (const line of text.split(/[\n;]+/)) {
    const i = line.search(/[:=]/); if (i < 1) continue;
    const key = HEALTH_KEYS.find(([re]) => re.test(line.slice(0, i).trim().toLowerCase().replace(/[_-]/g, " ")))?.[1];
    const v = line.slice(i + 1).trim();
    if (!key || !v) continue;
    if (key === "date") { const m = v.match(/\d{4}-\d{2}-\d{2}/); if (m) out.date = m[0]; continue; }
    if (key === "bed" || key === "wake") { const c = clock(v); if (c) out[key] = c; continue; }
    let n = parseFloat(v.replace(/,(?=\d{3}\b)/g, "").replace(",", ".")); if (!Number.isFinite(n)) continue;
    if (key === "activeKcal" && /kj/i.test(v)) n /= 4.184;
    n = key === "vo2max" ? Math.round(n * 10) / 10 : Math.round(n);
    const [lo, hi] = RANGE[key]; if (n >= lo && n <= hi) out[key] = n;
  }
  return out;
}
export const HEALTH_FIELDS = Object.keys(RANGE);
// Merge a parsed reading into a day's log. Sleep you typed in yourself is never overwritten.
export function mergeHealth(log = {}, h, at = Date.now()) {
  const out = { ...log, appleSyncedAt: at };
  for (const k of HEALTH_FIELDS) if (h[k] != null) out[k] = h[k];
  if (h.bed && h.wake && (!log.sleep || log.sleep.src === "apple")) out.sleep = { ...(log.sleep || {}), bedtime: h.bed, wakeTime: h.wake, src: "apple" };
  return out;
}

// ── Changes suggested by Claude (connector or paste) ─────────
// Text from outside the app: keep only known kinds and fields, with sane types and lengths.
const CHANGE_FIELDS = {
  add_task: ["title", "date", "time", "duration_min", "category", "notes", "project_id"], edit_task: ["task_id", "title", "date", "time", "duration_min", "notes"],
  delete_task: ["task_id"], complete_task: ["task_id"], add_chore: ["title", "repeat"], add_project: ["title", "hours_per_week", "total_hours", "deadline"],
  set_weekly_goal: ["goal"], add_goal_step: ["text", "date"], log_meal: ["title", "date", "calories", "protein_g", "carbs_g", "fat_g"], remember: ["text"],
};
export const CHANGE_TYPES = Object.keys(CHANGE_FIELDS);
const NUMERIC = { duration_min: 1440, hours_per_week: 100, total_hours: 10000, calories: 10000, protein_g: 1000, carbs_g: 2000, fat_g: 1000 };
export function cleanChanges(list) {
  return (Array.isArray(list) ? list : []).slice(0, 40).map(c => {
    const fields = Object.hasOwn(CHANGE_FIELDS, c?.type) && CHANGE_FIELDS[c.type]; if (!fields) return null;
    const out = { type: c.type };
    for (const f of fields) {
      const v = c[f]; if (v == null) continue;
      if (NUMERIC[f]) { const n = Number(v); if (Number.isFinite(n) && n >= 0) out[f] = Math.min(n, NUMERIC[f]); }
      else if (typeof v === "string") out[f] = v.trim().slice(0, f === "notes" ? 1000 : 200);
    }
    if (c.type === "add_task") { out.category ||= "other"; out.time ||= ""; }
    if (c.type === "add_chore" && !["once", "daily", "weekly"].includes(out.repeat)) out.repeat = "once";
    return out;
  }).filter(Boolean);
}
/** Find {"message","changes"} in a pasted reply, with or without the chat around it. */
export function parseClaudeReply(text) {
  const s = String(text || "").replace(/[“”]/g, '"');
  for (let a = s.indexOf("{"), n = 0; a >= 0 && n < 50; a = s.indexOf("{", a + 1), n++)
    for (let b = s.lastIndexOf("}"), k = 0; b > a && k < 20; b = s.lastIndexOf("}", b - 1), k++) {
      try { const o = JSON.parse(s.slice(a, b + 1)), changes = cleanChanges(o.changes); if (changes.length) return { message: typeof o.message === "string" ? o.message.slice(0, 2000) : "", changes }; } catch {}
    }
  return null;
}
export const COACH_GUIDE = `You are helping one person run their week through their planner, Feliz Dias. They play football, have a job, personal projects and a faith practice. Have a normal back-and-forth conversation and help them plan a week they can actually live.

Planning
- "free" lists open time per day after work, calendar, existing tasks and wind-down. Put new or moved items inside it, with a length that fits, and leave some empty.
- Sleep, work and matches are fixed unless they say otherwise. No hard sessions (football, run, gym) the day before a match, at most two training sessions a day, and one easier day a week.
- If sleep, recovery or HRV is clearly down on their own recent days, or something hurts, lighten training first. Missing data means unknown, not bad.
- Projects have weekly hours and sometimes a deadline. If it can't all fit, say so with the numbers and offer the trade-off.
- Use the "fuel" figures for food advice, and respect "memory".

Talking
- Keep it short unless they ask for detail. Ask one question at a time when the answer would change the plan.
- Never invent sessions, numbers or readings. Refer to existing tasks by the ids given.
- They approve every change inside the app, so say you've suggested it, not that it's done. Don't repeat ones they declined.
- Support their lifestyle choices, and be straight about how strong the evidence is if asked. For sharp, lasting or worsening pain, chest symptoms, fainting or signs of under-eating, advise a doctor or physio.`;
