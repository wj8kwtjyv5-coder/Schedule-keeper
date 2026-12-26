import { handle, storageReady, db, KEYS } from "../lib/server.js";

// What's connected, in words the app can show
export default handle(async (req, res) => {
  const out = { storage: false };
  if (!storageReady()) out.storageError = "No database connected in Vercel → Storage";
  else try { await db().exists(KEYS.state); out.storage = true; } catch { out.storageError = "The database didn't respond"; }
  res.status(200).json(out);
});
