import Anthropic from "@anthropic-ai/sdk";
import { handle, storageReady, db, KEYS, anthropicKey } from "../lib/server.js";
import { MODEL, explain } from "./coach.js";

// What's connected, in words the app can show. Checking the model costs nothing.
export default handle(async (req, res) => {
  const out = { storage: false, coach: false };
  if (!storageReady()) out.storageError = "No database connected in Vercel → Storage";
  else try { await db().exists(KEYS.state); out.storage = true; } catch { out.storageError = "The database didn't respond"; }
  if (!anthropicKey()) out.coachError = "ANTHROPIC_API_KEY isn't set in Vercel";
  else try { await new Anthropic({ apiKey: anthropicKey(), maxRetries: 0, timeout: 10_000 }).models.retrieve(MODEL); out.coach = true; } catch (e) { out.coachError = explain(e); }
  res.status(200).json(out);
});
