import test, { after } from "node:test"; import assert from "node:assert/strict"; import http from "node:http";
// Fake Upstash REST
const mem = new Map(); 
const cmd = ([c, k, ...a]) => { switch (c.toLowerCase()) {
  case "get": return mem.get(k) ?? null; case "set": mem.set(k, a[0]); return "OK"; case "exists": return +mem.has(k);
  case "hset": { const h = mem.get(k) || {}; for (let i = 0; i < a.length; i += 2) h[a[i]] = a[i + 1]; mem.set(k, h); return a.length / 2; }
  case "hgetall": return Object.entries(mem.get(k) || {}).flat(); case "hdel": { const h = mem.get(k) || {}; let n = 0; for (const f of a) if (f in h) { delete h[f]; n++; } return n; } } throw Error(c); };
const srv = http.createServer(async (q, r) => { let s = ""; for await (const c of q) s += c; r.setHeader("content-type", "application/json");
  const j = JSON.parse(s); r.end(JSON.stringify(q.url.includes("pipeline") ? j.map(c => ({ result: cmd(c) })) : { result: cmd(j) })); });
await new Promise(r => srv.listen(0, r)); after(() => srv.close());
const base = `http://127.0.0.1:${srv.address().port}`;
Object.assign(process.env, { KV_REST_API_URL: base, KV_REST_API_TOKEN: "t" }); delete process.env.SK_TOKEN;
const api = {}; for (const n of ["sync", "inbox", "health", "workout", "mcp", "status", "scriptable"]) api[n] = (await import(`../api/${n}.js`)).default;
async function call(n, { method = "GET", query = {}, body, key = "secret", headers = {} } = {}) { let out, code; const res = { setHeader() {}, status(c) { code = c; return res; }, json(o) { out = o; return res; }, send(o) { out = o; return res; }, end(o) { out = o; return res; } };
  await api[n]({ method, query, body, headers: { ...(key ? { "x-app-key": key } : {}), ...headers } }, res); return { code, out }; }
const P = (body, query) => ({ method: "POST", body, query });

test("nothing is served without the app key", async () => {
  for (const n of Object.keys(api)) assert.equal((await call(n)).code, 503, n);
  process.env.SK_TOKEN = "secret";
  for (const n of Object.keys(api)) for (const key of [null, "wrong", "secre"]) assert.equal((await call(n, { key })).code, 401, n);
  assert.equal((await call("sync", { key: null, query: { k: "secret" } })).code, 200);
});
test("ticks from outside reach the app through the inbox exactly once", async () => {
  const state = { tasks: [{ id: "a", date: "2000-01-01", title: "A", completed: false }], habits: [{ id: "h", title: "Pray" }], habitLogs: {}, tz: "Europe/London" };
  assert.equal((await call("sync", P(state))).code, 200); assert.equal((await call("sync", P({ nope: 1 }))).code, 400);
  await call("sync", P(null, { action: "complete", taskId: "a" })); await call("sync", P(null, { action: "toggleHabit", habitId: "h" })); await call("inbox", P(null, { add: "Buy milk" }));
  const { items } = (await call("inbox")).out; assert.deepEqual(items.map(i => i.type).sort(), ["done", "habit", "task"]);
  assert.match(items.find(i => i.type === "task").date, /^\d{4}-/); assert.equal((await call("sync")).out.tasks.length, 2); assert.equal((await call("sync")).out.tasks[0].completed, true);
  await call("inbox", P({ ack: items.map(i => i.id) })); assert.equal((await call("inbox")).out.items.length, 0);
});
test("health readings merge per day; workouts dedupe and tolerate Shortcut formats", async () => {
  const d = new Date().toISOString().slice(0, 10);
  await call("health", P({ data: `date: ${d}\nsteps: 5,000\nrhr: 50` })); const r = await call("health", P({ date: d, steps: "8000 count" })); assert.equal(r.code, 200);
  const h = (await call("inbox")).out.health[d]; assert.equal(h.steps, 8000); assert.equal(h.restingHR, 50); assert.equal((await call("health", P({ data: "hi" }))).code, 400);
  const w = { add: "1", wt: "Running", wd: "0:41:30", wcal: "412.6 kcal", wstart: new Date().toISOString() };
  await call("workout", { query: w }); await call("workout", { query: w }); const ws = (await call("workout")).out; assert.equal(ws.length, 1); assert.equal(ws[0].duration, 42); assert.equal(ws[0].calories, 412.6);
  await call("inbox", P({ busy: [{ date: d, start: "09:00", end: "10:00", title: "X" }, { date: d, start: "11:00", end: "10:00" }] })); assert.equal((await call("inbox")).out.busy.events.length, 1);
});
const rpc = (method, params, id = 1) => call("mcp", { method: "POST", key: null, headers: { "x-api-key": "secret" }, body: { jsonrpc: "2.0", ...(id == null ? {} : { id }), method, params } });
const tool = async (name, args) => (await rpc("tools/call", { name, arguments: args })).out.result;
test("Claude connector: handshake, read, and suggestions that only queue", async () => {
  assert.equal((await call("mcp", { method: "GET" })).code, 405);
  assert.equal((await rpc("initialize", { protocolVersion: "2025-06-18" })).out.result.protocolVersion, "2025-06-18"); assert.equal((await rpc("initialize", { protocolVersion: "1999" })).out.result.protocolVersion, "2025-11-25");
  assert.equal((await rpc("notifications/initialized", {}, null)).code, 202); assert.equal((await rpc("nope")).out.error.code, -32601);
  assert.deepEqual((await rpc("tools/list")).out.result.tools.map(t => t.name), ["get_planner", "suggest_changes"]);
  await call("sync", P({ tasks: [{ id: "a", title: "A" }] })); assert.equal((await tool("get_planner")).isError, true);
  await call("sync", P({ tasks: [{ id: "a", title: "A" }], snapshot: { tasks: ["A"] }, savedAt: Date.now(), tz: "Europe/London" }));
  assert.equal((await tool("suggest_changes", { message: "Rest", changes: [{ type: "delete_task", task_id: "a", evil: 1 }, { type: "wipe" }, { type: "constructor" }] })).isError, undefined);
  assert.equal((await tool("suggest_changes", { message: "x", changes: [{ type: "wipe" }] })).isError, true);
  assert.equal((await call("sync")).out.tasks.length, 1); assert.deepEqual((await call("inbox")).out.items.map(i => i.changes), [[{ type: "delete_task", task_id: "a" }]]);
  const p = JSON.parse((await tool("get_planner")).content[0].text); assert.deepEqual(p.planner, { tasks: ["A"] }); assert.equal(p.waitingForApproval.length, 1);
});
test("widget download has the address and key filled in", async () => {
  const f = JSON.parse((await call("scriptable", { headers: { host: "app.example" } })).out);
  assert.ok(f.script.includes('const APP_URL = "https://app.example";')); assert.ok(f.script.includes('const APP_KEY = "secret";'));
});
