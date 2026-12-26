/**
 * Custom connector for the owner's own Claude app (MCP over Streamable HTTP, stateless).
 * The conversation happens in Claude, on their Claude plan, so this costs no API tokens.
 * Claude can read the planner and queue suggestions; the app asks for approval before applying any.
 * Auth: the app key in the x-api-key header.
 */
import { handle, db, KEYS, body } from "../lib/server.js";
import { addToInbox } from "./inbox.js";
import { cleanChanges, CHANGE_TYPES, COACH_GUIDE } from "../planner.js";

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const s = description => ({ type: "string", description }), n = description => ({ type: "number", description });
const TOOLS = [
  { name: "get_planner", title: "Read my planner", annotations: { readOnlyHint: true, openWorldHint: false },
    description: "Read the current schedule, free time, projects, goals, habits, recent health data and what the user approved or declined. Call this at the start of a conversation about their day, week, training, projects or health, and again if they say they changed something.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "suggest_changes", title: "Suggest changes", annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: "Send suggested changes to the planner. Nothing is applied until the user approves it in Feliz Dias → Coach. Call get_planner first and use its task and project ids.",
    inputSchema: { type: "object", additionalProperties: false, required: ["message", "changes"], properties: {
      message: s("One or two plain sentences on what you suggest and why; shown above the suggestions"),
      changes: { type: "array", minItems: 1, maxItems: 40, items: { type: "object", required: ["type"], additionalProperties: false, properties: {
        type: { type: "string", enum: CHANGE_TYPES }, task_id: s("edit_task, delete_task, complete_task: existing task id"), title: s("add_task, edit_task, add_chore, add_project, log_meal"),
        date: s("YYYY-MM-DD: add_task, edit_task, add_goal_step, log_meal"), time: s("24h HH:MM, or empty for no set time"), duration_min: n("Length in minutes"),
        category: { type: "string", enum: ["run", "football", "game", "bike", "gym", "swim", "pilates", "recovery", "sauna", "redlight", "project", "work", "other"] }, notes: s("Optional detail"), project_id: s("When category is project"),
        repeat: { type: "string", enum: ["once", "daily", "weekly"] }, hours_per_week: n("add_project"), total_hours: n("add_project, if known"), deadline: s("add_project: YYYY-MM-DD"),
        goal: s("set_weekly_goal"), text: s("add_goal_step, or remember: a lasting fact or preference"),
        calories: n("log_meal"), protein_g: n("log_meal"), carbs_g: n("log_meal"), fat_g: n("log_meal") } } } } } },
];

async function getPlanner() {
  const kv = db(), [state, health, inbox] = await Promise.all([kv.get(KEYS.state), kv.hgetall(KEYS.health), kv.hgetall(KEYS.inbox)]);
  if (!state?.snapshot) return { error: "The planner hasn't synced yet. Ask the user to open Feliz Dias and connect it in More → Connections." };
  const tz = state.tz || "Europe/London";
  return {
    now: new Date().toLocaleString("en-GB", { timeZone: tz, weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" }),
    snapshotTaken: new Date(state.savedAt).toLocaleString("en-GB", { timeZone: tz }),
    note: "The snapshot is from the last time the app was open. If it's from an earlier day, or the user changed something since, ask them to open Feliz Dias and then read it again.",
    planner: state.snapshot,
    newerHealth: Object.fromEntries(Object.entries(health || {}).filter(([, h]) => h.at > state.savedAt)),
    waitingForApproval: Object.values(inbox || {}).filter(i => i.type === "suggest").map(i => i.changes),
  };
}
const text = (o, isError = false) => ({ content: [{ type: "text", text: typeof o === "string" ? o : JSON.stringify(o) }], ...(isError ? { isError } : {}) });

async function run({ name, arguments: args = {} }) {
  if (name === "get_planner") { const p = await getPlanner(); return text(p, !!p.error); }
  const changes = cleanChanges(args.changes);
  if (!changes.length) return text("No valid changes in that request.", true);
  await addToInbox([{ type: "suggest", message: args.message, changes }]);
  return text(`Sent ${changes.length} suggestion${changes.length > 1 ? "s" : ""}. Nothing has changed yet: the user approves them in Feliz Dias → Coach.`);
}

export default handle(async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const m = body(req), ok = result => res.status(200).json({ jsonrpc: "2.0", id: m.id, result }), fail = (code, message) => res.status(200).json({ jsonrpc: "2.0", id: m.id ?? null, error: { code, message } });
  if (m.jsonrpc !== "2.0" || typeof m.method !== "string") return fail(-32600, "Invalid request");
  if (m.id === undefined) return res.status(202).end();
  if (m.method === "initialize") return ok({ protocolVersion: VERSIONS.includes(m.params?.protocolVersion) ? m.params.protocolVersion : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: "feliz-dias", title: "Feliz Dias", version: "1.0.0" }, instructions: COACH_GUIDE });
  if (m.method === "ping") return ok({});
  if (m.method === "tools/list") return ok({ tools: TOOLS });
  if (m.method === "tools/call") return TOOLS.some(t => t.name === m.params?.name) ? ok(await run(m.params)) : fail(-32602, "Unknown tool");
  return fail(-32601, "Method not found");
});
