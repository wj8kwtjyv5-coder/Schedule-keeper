# Feliz Dias: setup

The app works on its own: tasks, chores, projects, Plan my week, and activity typed or pasted in.
Talking to Claude also works straight away: Coach → **Talk to Claude** copies your week into your own Claude app, and you paste its plan back.
The steps below add backup, Apple Watch data, Apple Reminders and a direct Claude link.

The app never calls a paid AI service, so there are no token charges. An `ANTHROPIC_API_KEY` in Vercel is no longer used and can be deleted.

## 1. Vercel (once)
1. **Storage** → add **Upstash Redis** (choose the Free plan) and connect it to this project.
2. **Settings → Environment Variables**:
   - `SK_TOKEN`: a long private password (the app can make one: More → Connections → "Make a strong key")
3. **Redeploy** so the new settings take effect.

## 2. iPhone
1. Open the site in Safari → Share → **Add to Home Screen**.
2. In the app: **More → Connections**, enter the same password as `SK_TOKEN`, tap **Connect**. It shows what is and isn't working.

The Home Screen app keeps its data separately from Safari. Until Connections is on, use **More → Export** before removing the icon.

## 3. Apple data
**More → Connections → Set up iPhone & Watch** has the steps, with the addresses ready to copy.

| What | How |
|---|---|
| Steps, Move, Exercise, heart rate | A Shortcut sends the day's totals, or copies them for you to paste |
| Workouts | A Shortcuts automation when a Watch workout ends. It ticks off the matching planned session |
| Reminders, Watch alerts, Calendar | The free Scriptable app keeps a "Feliz Dias" list in Apple Reminders in step with the app |

Websites and Scriptable can't read Apple Health, which is why health data goes through Shortcuts.

## 4. Claude app (free)
**More → Connections → Connect the Claude app** has the address and key. Claude's Free plan allows one custom connector. Claude can read the planner and send suggestions; they wait in Coach until you approve them.

## Extras
- **Tick off the next task**: a shortcut with *Get Contents of URL*, method POST, `https://YOUR-APP/api/sync?action=completeNext&k=YOUR_KEY`. Assign it to Back Tap.

## Privacy
Every `/api` address needs the private key and refuses all requests until `SK_TOKEN` is set. The downloaded widget file and the copied addresses contain the key, so don't share them. When you talk to Claude about your week, your schedule, projects and recent health entries go to your Claude account.

## Development
`npm test` runs the planner, API and widget tests.
