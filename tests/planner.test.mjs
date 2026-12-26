import test from "node:test"; import assert from "node:assert/strict";
import { planWeek, freeSlots, conflictsFor, parseHealthText, mergeHealth, projectStats, toMins, taskMinutes, busyBlocks, parseDate } from "../planner.js";
const now = new Date(2027, 0, 4, 7, 0); // Monday 07:00
const targets = { run: 5, football: 5, bike: 3, pilates: 2, recovery: 2, sauna: 5, redlight: 3 };
const base = { tasks: [], projects: [], busy: [], settings: { weekTargets: targets, constraints: { wake: "05:00", bed: "21:00" } } };
const overlaps = (ctx, plan) => { const all = { ...ctx, tasks: [...ctx.tasks, ...plan.tasks.map((t, i) => ({ ...t, id: "n" + i }))] };
  return plan.tasks.flatMap((t, i) => conflictsFor(all, t, "n" + i)); };

test("a plan never overlaps work, calendar, tasks or itself, and stays inside waking hours", () => {
  for (const bed of ["21:00", "23:30"]) {
    const ctx = { ...base, settings: { ...base.settings, constraints: { wake: "05:00", bed } }, busy: [{ date: "2027-01-05", start: "17:00", end: "19:00", title: "Dentist" }],
      tasks: [{ id: "a", date: "2027-01-06", time: "18:00", title: "Football session", category: "football" }], projects: [{ id: "p", title: "Site", hoursPerWeek: 6 }] };
    const plan = planWeek(ctx, { now });
    assert.ok(plan.tasks.length > 5); assert.deepEqual(overlaps(ctx, plan), []);
    for (const t of plan.tasks) { assert.ok(toMins(t.time) >= 330); assert.ok(toMins(t.time) + t.duration <= toMins(bed) - 60); assert.ok(t.date > "2027-01-04" || toMins(t.time) >= 430); }
  }
});
test("at most two sessions a day, no hard work on or before match day", () => {
  const ctx = { ...base, tasks: [{ id: "g", date: "2027-01-09", time: "14:00", title: "Game", category: "game" }] };
  const { tasks } = planWeek(ctx, { now });
  const S = ["run", "football", "bike", "pilates", "gym", "swim"];
  for (const d of new Set(tasks.map(t => t.date))) assert.ok(tasks.filter(t => t.date === d && S.includes(t.category)).length <= 2);
  assert.equal(tasks.filter(t => ["2027-01-08", "2027-01-09"].includes(t.date) && ["run", "football", "gym"].includes(t.category)).length, 0);
});
test("low recovery blocks hard sessions today", () => {
  const hard = p => p.tasks.filter(t => t.date === "2027-01-04" && ["run", "football"].includes(t.category)).length;
  assert.equal(hard(planWeek(base, { now, recovery: 20 })), 0);
  assert.ok(hard(planWeek(base, { now, recovery: 80 })) > 0);
});
test("project hours: counts done + scheduled, respects free day, reports what doesn't fit", () => {
  const p = { id: "p", title: "Site", hoursPerWeek: 4, sessionMins: 60 };
  const ctx = { ...base, settings: { ...base.settings, weekTargets: {}, freeDay: 0 }, projects: [p], tasks: [{ id: "x", projectId: "p", category: "project", title: "Site", date: "2027-01-05", time: "18:00", duration: 60 }] };
  const plan = planWeek(ctx, { now });
  assert.equal(plan.tasks.reduce((a, t) => a + t.duration, 0), 180);
  assert.ok(plan.tasks.every(t => parseDate(t.date).getDay() !== 0));
  const big = planWeek({ ...ctx, projects: [{ ...p, hoursPerWeek: 60 }] }, { now });
  assert.ok(big.notes.some(n => /fits/.test(n)));
  for (const d of new Set(big.tasks.map(t => t.date))) assert.ok(big.tasks.filter(t => t.date === d).reduce((a, t) => a + t.duration, 0) <= 180);
});
test("unrealistic deadline is called out", () => {
  const p = { id: "p", title: "Exam", hoursPerWeek: 2, totalHours: 40, deadline: "2027-01-18" };
  assert.ok(projectStats(p, [], "2027-01-04").needPerWeek > 19);
  assert.ok(planWeek({ ...base, settings: { ...base.settings, weekTargets: {} }, projects: [p] }, { now }).notes.some(n => /miss/.test(n)));
});
test("re-planning after applying adds nothing", () => {
  const ctx = { ...base, projects: [{ id: "p", title: "Site", hoursPerWeek: 3 }] };
  const first = planWeek(ctx, { now }); const ctx2 = { ...ctx, tasks: first.tasks.map((t, i) => ({ ...t, id: "n" + i })) };
  const second = planWeek(ctx2, { now }); assert.deepEqual(overlaps(ctx2, second), []);
  assert.ok(second.tasks.length <= 1, JSON.stringify(second.tasks));
});
test("work marker tasks don't double as work; durations", () => {
  assert.equal(busyBlocks({ tasks: [{ id: 1, date: "2027-01-04", time: "17:00", title: "Work ends", category: "work" }] }, "2027-01-04").length, 1);
  assert.equal(taskMinutes({ title: "Bike 35min Zone 2 + 6×10s spin-ups" }), 35); assert.equal(taskMinutes({ title: "Study 1.5h" }), 90); assert.equal(taskMinutes({ title: "Run 30min", duration: 50 }), 50);
  assert.deepEqual(freeSlots(base, "2027-01-03", { now }), []);
});
test("health text", () => {
  assert.deepEqual(parseHealthText("date: 2027-01-03\nSteps: 8,432 count\nMove: 512.3 kcal\nexercise=41 min\nstand: 11\nResting heart rate: 52 count/min\nHRV: 71.6 ms\nbed: 3 Jan 2027 at 21:10\nwake: 5:02 AM\njunk\nsteps goal: 3"),
    { date: "2027-01-03", steps: 8432, activeKcal: 512, exerciseMin: 41, standHrs: 11, restingHR: 52, hrv: 72, bed: "21:10", wake: "05:02" });
  assert.deepEqual(parseHealthText("steps:\nrhr: 900\nmove: 2092 kJ"), { activeKcal: 500 });
  assert.deepEqual(parseHealthText({ steps: 12, hrv: "" }), { steps: 12 });
  const mine = { sleep: { bedtime: "22:00", wakeTime: "06:00", quality: 4 } };
  assert.equal(mergeHealth(mine, { bed: "21:00", wake: "05:00", steps: 5 }).sleep.bedtime, "22:00");
  assert.equal(mergeHealth({}, { bed: "21:00", wake: "05:00" }).sleep.src, "apple");
});

test("pasted Claude replies", async () => {
  const { parseClaudeReply } = await import("../planner.js"), j = '{"message":"Easy","changes":[{"type":"add_task","title":"Run","date":"2027-01-05","duration_min":"40"}]}';
  for (const t of [j, "Sure {see below}\n```json\n" + j + "\n```\nOK {?}", j.replace(/"/g, (_, i) => i % 2 ? "“" : "”")]) assert.deepEqual(parseClaudeReply(t), { message: "Easy", changes: [{ type: "add_task", title: "Run", date: "2027-01-05", duration_min: 40, category: "other", time: "" }] });
  for (const t of ["", "hello", '{"changes":[{"type":"x"}]}', "{".repeat(500)]) assert.equal(parseClaudeReply(t), null);
});
