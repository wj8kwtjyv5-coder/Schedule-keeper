import test, { after } from "node:test"; import assert from "node:assert/strict"; import http from "node:http";
// Fake Upstash REST + fake Anthropic on one local server
const mem = new Map(); let claude = null, lastReq = null;
const cmd = ([c, k, ...a]) => { switch (c.toLowerCase()) {
  case "get": return mem.get(k) ?? null; case "set": mem.set(k, a[0]); return "OK"; case "exists": return +mem.has(k);
  case "hset": { const h = mem.get(k) || {}; for (let i = 0; i < a.length; i += 2) h[a[i]] = a[i + 1]; mem.set(k, h); return a.length / 2; }
  case "hgetall": return Object.entries(mem.get(k) || {}).flat(); case "hdel": { const h = mem.get(k) || {}; let n = 0; for (const f of a) if (f in h) { delete h[f]; n++; } return n; } } throw Error(c); };
const srv = http.createServer(async (q, r) => { let s = ""; for await (const c of q) s += c; r.setHeader("content-type", "application/json");
  if (q.url.startsWith("/v1/")) { lastReq = { url: q.url, headers: q.headers, body: s && JSON.parse(s) }; r.statusCode = claude.status || 200; return r.end(JSON.stringify(claude.body)); }
  const j = JSON.parse(s); r.end(JSON.stringify(q.url.includes("pipeline") ? j.map(c => ({ result: cmd(c) })) : { result: cmd(j) })); });
await new Promise(r => srv.listen(0, r)); after(() => srv.close());
const base = `http://127.0.0.1:${srv.address().port}`;
Object.assign(process.env, { KV_REST_API_URL: base, KV_REST_API_TOKEN: "t", ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: "sk-test" }); delete process.env.SK_TOKEN;
const api = {}; for (const n of ["sync", "inbox", "health", "workout", "coach", "status", "scriptable", "nutrition"]) api[n] = (await import(`../api/${n}.js`)).default;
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
const msg = (o, stop = "end_turn") => ({ body: { id: "m", type: "message", role: "assistant", model: "x", content: [{ type: "thinking", thinking: "", signature: "s" }, { type: "text", text: typeof o === "string" ? o : JSON.stringify(o) }], stop_reason: stop, usage: { input_tokens: 1, output_tokens: 1 } } });
test("coach sends the conversation and snapshot, returns proposals", async () => {
  claude = msg({ reply: "Hi", proposals: [{ type: "delete_task", task_id: "a" }] });
  const r = await call("coach", P({ messages: [{ role: "assistant", content: "greeting" }, { role: "user", content: "one" }, { role: "assistant", content: "two" }, { role: "user", content: "three" }], context: { today: "2027-01-04" } }));
  assert.deepEqual(r.out, { reply: "Hi", proposals: [{ type: "delete_task", task_id: "a" }] });
  const b = lastReq.body; assert.deepEqual(b.messages.map(m => m.role), ["user", "assistant", "user"]); assert.match(b.messages[2].content[1].text, /2027-01-04/);
  assert.equal(b.model, "claude-opus-5-6"); assert.equal(b.output_config.format.type, "json_schema"); assert.equal(lastReq.headers.authorization, "Bearer sk-test");
  const walk = s => { if (s?.type === "object") { assert.equal(s.additionalProperties, false); for (const k of s.required) assert.ok(k in s.properties); Object.values(s.properties).forEach(walk); } s?.anyOf?.forEach(walk); if (s?.items) walk(s.items); }; walk(b.output_config.format.schema);
  assert.equal((await call("coach", P({ messages: [] }))).code, 400);
});
test("coach explains what's wrong instead of hiding it", async () => {
  const err = (status, type, message) => ({ status, body: { type: "error", error: { type, message } } }), ask = () => call("coach", P({ messages: [{ role: "user", content: "x" }] }));
  claude = err(401, "authentication_error", "invalid x-api-key"); let r = await ask(); assert.equal(r.code, 502); assert.match(r.out.error, /rejected the API key/);
  claude = err(400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API."); r = await ask(); assert.match(r.out.error, /out of credit/);
  claude = msg({ reply: "x", proposals: [] }, "refusal"); r = await ask(); assert.match(r.out.error, /declined/);
  claude = err(401, "authentication_error", "bad"); r = await call("status"); assert.deepEqual([r.out.storage, r.out.coach], [true, false]); assert.match(r.out.coachError, /rejected/);
  claude = { body: { id: "claude-opus-5-6", type: "model" } }; assert.equal((await call("status")).out.coach, true);
});
test("widget download has the address and key filled in", async () => {
  const f = JSON.parse((await call("scriptable", { headers: { host: "app.example" } })).out);
  assert.ok(f.script.includes('const APP_URL = "https://app.example";')); assert.ok(f.script.includes('const APP_KEY = "secret";'));
});
