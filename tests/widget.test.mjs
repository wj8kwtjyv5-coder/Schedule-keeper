// Runs widget.js against a fake Scriptable: Reminders, Calendar and Request are in-memory.
import test from "node:test"; import assert from "node:assert/strict"; import { readFileSync } from "node:fs";
const src = readFileSync(new URL("../widget.js", import.meta.url), "utf8").replace('const APP_URL = "";', 'const APP_URL = "https://x.app";').replace('const APP_KEY = "";', 'const APP_KEY = "k";');
const pad = n => String(n).padStart(2, "0"), day = n => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const any = () => new Proxy(function () {}, { get: (_, k) => k === Symbol.toPrimitive ? () => 0 : k === "then" ? undefined : any(), apply: () => any(), construct: () => any(), set: () => true });
async function run(state, store, events = []) {
  let n = store.length, sent = null;
  class Reminder { constructor() { this.identifier = "id" + n++; this.isCompleted = false; this.dueDate = null; } save() { if (!store.includes(this)) store.push(this); } remove() { store.splice(store.indexOf(this), 1); } static async all() { return [...store]; } }
  class Request { constructor(u) { this.url = u; } async loadJSON() { if (this.url.endsWith("/api/sync")) { assert.equal(this.headers["x-app-key"], "k"); return structuredClone(state); } sent = JSON.parse(this.body); return {}; } }
  const g = { args: {}, config: { widgetFamily: "small" }, Reminder, Request, Calendar: { findOrCreateForReminders: async () => ({}) }, CalendarEvent: { between: async () => events }, Script: any(), Color: any(), Font: any(), ListWidget: any(), LinearGradient: any(), Point: any(), Size: any(), console };
  await new (Object.getPrototypeOf(async function () {}).constructor)(...Object.keys(g), src)(...Object.values(g));
  return { sent, Reminder };
}
const T = (id, o = {}) => ({ id, title: id, date: day(1), time: "18:00", category: "football", completed: false, ...o });

test("tasks become reminders once, with alerts; work, past and far-off ones don't", async () => {
  const store = [], state = { tasks: [T("a"), T("b", { time: "" }), T("w", { category: "work" }), T("old", { date: day(-1) }), T("far", { date: day(20) })] };
  await run(state, store); await run(state, store);
  assert.deepEqual(store.map(r => r.title).sort(), ["a", "b"]);
  assert.equal(store.find(r => r.title === "a").dueDate.getHours(), 18); assert.equal(store.find(r => r.title === "a").dueDateIncludesTime, true); assert.equal(store.find(r => r.title === "b").dueDateIncludesTime, false);
});
test("ticks travel both ways, and un-ticking in the app wins if it's newer", async () => {
  const store = [], state = { tasks: [T("a"), T("b"), T("c")] }; await run(state, store);
  const r = x => store.find(r => r.title === x);
  r("a").isCompleted = true; r("a").completionDate = new Date(1000); r("c").isCompleted = true; r("c").completionDate = new Date(1000); state.tasks[1].completed = true; state.tasks[2].reopenedAt = 2000;
  const { sent } = await run(state, store);
  assert.deepEqual(sent.items, [{ type: "done", taskId: "a", at: 1000 }]); assert.equal(r("b").isCompleted, true); assert.equal(r("c").isCompleted, false);
});
test("a reminder added on the phone becomes a task once and survives until the app has it", async () => {
  const store = [], state = { tasks: [T("a")] }; const { Reminder } = await run(state, store);
  const mine = new Reminder(); mine.identifier = "ABC"; mine.title = "Buy boots"; mine.dueDate = new Date(2027, 0, 5, 9, 30); mine.dueDateIncludesTime = true; store.push(mine);
  const one = await run(state, store); assert.deepEqual(one.sent.items, [{ type: "task", taskId: "r-ABC", title: "Buy boots", notes: "", date: "2027-01-05", time: "09:30" }]);
  const two = await run(state, store); assert.deepEqual(two.sent.items, []); assert.ok(store.includes(mine));
});
test("deleted, renamed and duplicated", async () => {
  const store = [], state = { tasks: [T("a"), T("b")] }; await run(state, store);
  store.push(Object.assign(Object.create(Object.getPrototypeOf(store[0])), store[0]));
  state.tasks = [T("a", { title: "New name", time: "19:00" })]; state.deletedIds = ["b"];
  await run(state, store); assert.deepEqual(store.map(r => [r.title, r.dueDate.getHours()]), [["New name", 19]]);
});
test("calendar: timed events only, clipped at midnight", async () => {
  const e = (s, x, o) => ({ title: "E", startDate: new Date(2027, 0, 4, s), endDate: new Date(2027, 0, x > 24 ? 5 : 4, x % 24), ...o });
  const { sent } = await run({ tasks: [] }, [], [e(9, 10), e(22, 26), e(0, 23, { isAllDay: true }), e(12, 13, { availability: "free" })]);
  assert.deepEqual(sent.busy, [{ date: "2027-01-04", start: "09:00", end: "10:00", title: "E" }, { date: "2027-01-04", start: "22:00", end: "23:59", title: "E" }]);
});
