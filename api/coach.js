/**
 * POST /api/coach {messages:[{role,content}], context:{…}} → {reply, proposals:[…]}
 * One conversational turn. Claude never edits the schedule itself: it proposes
 * changes and the app shows them for approval.
 */
import Anthropic from "@anthropic-ai/sdk";
import { handle, body, anthropicKey } from "../lib/server.js";

export const MODEL = process.env.COACH_MODEL || "claude-opus-5-6";

const S = d => ({ type: "string", description: d });
const DATE = S("YYYY-MM-DD"), TIME = S("24h HH:MM, or empty string for no set time"), MIN = { type: "integer", description: "Length in minutes" };
const CAT = { type: "string", enum: ["run", "football", "game", "bike", "gym", "swim", "pilates", "recovery", "sauna", "redlight", "project", "work", "other"] };
const change = (type, props, optional = []) => ({
  type: "object", additionalProperties: false,
  properties: { type: { type: "string", const: type }, ...props },
  required: ["type", ...Object.keys(props).filter(k => !optional.includes(k))],
});
export const SCHEMA = {
  type: "object", additionalProperties: false, required: ["reply", "proposals"],
  properties: {
    reply: S("What to say to the athlete. Plain text, no markdown."),
    proposals: {
      type: "array", description: "Changes for the athlete to approve. Empty when just talking or asking.",
      items: { anyOf: [
        change("add_task", { title: S("Short title"), date: DATE, time: TIME, duration_min: MIN, category: CAT, notes: S("Execution detail, or empty"), project_id: S("Project id when category is project, else empty") }),
        change("edit_task", { task_id: S("Existing task id"), title: S("New title"), date: DATE, time: TIME, duration_min: MIN, notes: S("New notes") }, ["title", "date", "time", "duration_min", "notes"]),
        change("delete_task", { task_id: S("Existing task id") }),
        change("complete_task", { task_id: S("Existing task id") }),
        change("add_chore", { title: S("Chore"), repeat: { type: "string", enum: ["once", "daily", "weekly"] } }),
        change("add_project", { title: S("Project name"), hours_per_week: { type: "number" }, total_hours: { type: "number", description: "Total effort if known, else 0" }, deadline: S("YYYY-MM-DD or empty") }),
        change("set_weekly_goal", { goal: S("One goal for this week") }),
        change("add_goal_step", { text: S("A small step toward the weekly goal"), date: DATE }),
        change("remember", { text: S("A lasting fact or preference the athlete told you") }),
      ] },
    },
  },
};

const SYSTEM = `You are Coach, inside Feliz Dias, a training and life planner used by one person: a football player with a job, personal projects and a faith practice. You talk with them over time, and help them plan a week they can actually live.

Each of their messages is followed by a snapshot of the app as JSON. Trust the latest snapshot over anything said earlier: it is what the app contains now, including changes they approved or declined.

How to plan
- "free" lists the genuinely open time on each day, after work, calendar events, existing tasks and wind-down. Put new or moved items inside those gaps, with a length that fits, and leave some of the time empty. If moving one task opens time for another, propose both.
- Sleep, work and matches are fixed unless they say otherwise. Keep hard sessions (match, football, run, gym) off the day before a match, at most two training sessions in a day, and one easier day a week.
- Use the Apple Watch and check-in data. When recovery, sleep or HRV is clearly down against their own recent days, or something hurts, lighten the training before you touch anything else. Missing data means unknown, not bad.
- Projects have hours per week and sometimes a deadline. When it can't all fit, say so with the numbers and offer the trade-off; don't squeeze it in.
- For food, use the "fuel" figures in the snapshot so your advice matches the rest of the app.

How to talk
- It's a conversation. Usually two to five short sentences; longer only when they ask for a plan or an explanation. Ask a question when the answer would change the plan, one at a time.
- Only refer to things in the snapshot or the conversation. Never invent sessions, numbers or readings.
- Changes happen only if you put them in proposals and they approve them, so say "I've suggested", not "I've added". Refer to existing tasks by the ids in the snapshot. Don't repeat proposals they declined.
- Use "remember" when they tell you something lasting (an injury, a standing commitment, a preference), and respect what's already in "memory".

Their lifestyle choices are inspired by Marcos Llorente: whole foods, early nights, sauna and cold, time outdoors, prayer, and a personal discipline streak. Support these as their choices. If they ask whether something works, be straight about how strong the evidence is, and don't claim performance or hormone effects that aren't established. For sharp, lasting or worsening pain, chest symptoms, fainting, or signs of under-eating, advise a doctor or physio and ease the plan.`;

export function explain(e) {
  const m = e?.message || "";
  if (/credit balance/i.test(m)) return "Your Anthropic account is out of credit. Add some at console.anthropic.com → Billing.";
  if (e instanceof Anthropic.AuthenticationError) return "Anthropic rejected the API key. Create a new one at console.anthropic.com and update ANTHROPIC_API_KEY in Vercel.";
  if (e instanceof Anthropic.PermissionDeniedError || e instanceof Anthropic.NotFoundError) return `This API key can't use the model ${MODEL}.`;
  if (e instanceof Anthropic.RateLimitError) return "Claude is rate-limited right now. Try again in a minute.";
  if (e instanceof Anthropic.APIConnectionError) return "Couldn't reach Claude. Try again shortly.";
  if (e instanceof Anthropic.APIError) return `Claude returned an error (${e.status}).`;
  return "Something went wrong talking to Claude.";
}

export function toMessages(raw, context) {
  const msgs = (Array.isArray(raw) ? raw : [])
    .filter(m => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-30).map(m => ({ role: m.role, content: m.content.slice(0, 6000) }));
  while (msgs.length && msgs[0].role !== "user") msgs.shift();
  if (!msgs.length || msgs.at(-1).role !== "user") return null;
  msgs.at(-1).content = [{ type: "text", text: msgs.at(-1).content }, { type: "text", text: `<app_snapshot>\n${JSON.stringify(context || {})}\n</app_snapshot>` }];
  return msgs;
}

export default handle(async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  if (!anthropicKey()) return res.status(503).json({ error: "ANTHROPIC_API_KEY isn't set in Vercel.", code: "no_key" });
  const { messages, context } = body(req);
  const msgs = toMessages(messages, context);
  if (!msgs) return res.status(400).json({ error: "No message" });

  let r;
  try {
    r = await new Anthropic({ apiKey: anthropicKey(), timeout: 55_000, maxRetries: 0 }).messages.create({
      model: MODEL,
      max_tokens: 16000,
      system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
      messages: msgs,
      output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
    });
  } catch (e) {
    console.error("coach", e?.status, e?.message);
    return res.status(502).json({ error: explain(e), code: "claude" });
  }
  if (r.stop_reason !== "end_turn") return res.status(502).json({ error: r.stop_reason === "refusal" ? "Claude declined to answer that one. Try putting it another way." : "Claude's answer was cut off. Try asking for a bit less at once.", code: r.stop_reason });
  const out = JSON.parse(r.content.filter(b => b.type === "text").map(b => b.text).join(""));
  return res.status(200).json({ reply: out.reply, proposals: out.proposals });
});
