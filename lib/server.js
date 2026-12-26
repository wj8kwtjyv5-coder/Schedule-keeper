import { createHash, timingSafeEqual } from "node:crypto";
import { Redis } from "@upstash/redis";

const env = (...names) => { for (const n of names) if (process.env[n]) return process.env[n].trim(); return ""; };
export const anthropicKey = () => env("ANTHROPICAPIKEY", "ANTHROPIC_API_KEY").replace(/\s+/g, "");
export const appKey = () => env("SK_TOKEN");
const redisUrl = () => env("KV_REST_API_URL", "UPSTASH_REDIS_REST_URL");
const redisToken = () => env("KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_TOKEN");
export const storageReady = () => !!(redisUrl() && redisToken());

let redis;
export function db() {
  if (!storageReady()) throw Object.assign(new Error("Storage isn't connected in Vercel yet"), { code: "no_storage", status: 503 });
  return (redis ||= new Redis({ url: redisUrl(), token: redisToken() }));
}

const sha = s => createHash("sha256").update(String(s)).digest();
/**
 * Every endpoint here holds personal data or spends API credit, and the app's
 * URL is public, so requests need the private app key (SK_TOKEN in Vercel).
 * With no key configured, nothing is served.
 */
export function guard(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const want = appKey();
  if (!want) { res.status(503).json({ error: "Set SK_TOKEN in Vercel first", code: "no_app_key" }); return false; }
  const got = req.headers["x-app-key"] || String(req.headers.authorization || "").replace(/^Bearer /, "") || req.query?.k || "";
  if (!timingSafeEqual(sha(got), sha(want))) { res.status(401).json({ error: "Wrong or missing app key", code: "bad_app_key" }); return false; }
  return true;
}

export const handle = fn => async (req, res) => {
  if (!guard(req, res)) return;
  try { await fn(req, res); }
  catch (e) {
    if (!e.status) console.error(e);
    res.status(e.status || 500).json({ error: e.status ? e.message : "Server error", code: e.code || "server_error" });
  }
};

export const body = req => { const b = req.body; if (typeof b !== "string") return b || {}; try { return JSON.parse(b); } catch { return { data: b }; } };
export const KEYS = { state: "sk-state", workouts: "sk-workouts", inbox: "sk-inbox", health: "sk-health", busy: "sk-busy" };
export const localToday = tz => {
  const f = z => new Intl.DateTimeFormat("en-CA", { timeZone: z, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  try { return f(tz || "Europe/London"); } catch { return f("Europe/London"); }
};
