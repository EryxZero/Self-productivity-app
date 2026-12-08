# Daily Habit Tracker: Cloudflare + Supabase

Static app (`public/`) on Cloudflare, data in Supabase (email login, one row per user, realtime sync). Installable app (PWA) on desktop and mobile. Works offline from a local cache and an offline app shell.

## 1. Supabase

1. Create a project at supabase.com.
2. **SQL Editor**: run `supabase/schema.sql`, then `supabase/history.sql`.
3. **Project Settings → API**: copy the *Project URL* and the *anon/publishable* key.
4. **Authentication → URL Configuration**: set *Site URL* to your Cloudflare URL (also under Redirect URLs).
5. Once your account exists: Authentication → Sign In / Providers → turn off "Allow new users to sign up".

## 2. Configure

Edit `public/config.js` and paste the URL and anon key. Never the service_role key.

## 3. Deploy to Cloudflare

`wrangler deploy` (Workers static assets), or `wrangler pages deploy public --project-name daily-habit-tracker`.

Open the URL, create an account, sign in. On a phone use *Add to Home Screen*.

## Done when and Notes

The task, each scope and each actionable have two optional fields, shown right on the Active task page: **Done when** (how you will know it is really done) and **Notes** (anything to remember next time). The physical action has neither. Tap a field to edit it in place; it saves as you type.

They are stored in the database, not inside the app state: run `supabase/notes.sql` once. Each field is one row in `item_notes`, every change is kept as a revision in `item_notes_history` (last 30), and a second device that edits the same field is merged, not overwritten. This device keeps a cache and a queue, so edits made offline are sent later. Without an account, they stay on this device until you sign in. Backups (Export / Restore) include them.

When every scope is complete, an "Is it really done?" card shows your Done when lines and asks Yes (archive) or Not yet (add an actionable).

## 4. Background reminders (optional)

Run `supabase/push.sql`, deploy `supabase/functions/send-due/index.ts` as an Edge Function (secrets: `VAPID_SUBJECT`, `VAPID_PUBLIC`, `VAPID_PRIVATE`, `CRON_SECRET`), and add the every-minute timer shown at the bottom of `push.sql`. After deploying the app, run `supabase/step2_lockdown.sql`.

## How sync works

- The whole app state is one row in `user_data` (RLS: each user sees only their own). The row has a `rev` counter.
- Every change is saved locally and pushed after a short delay. The push only succeeds if the server `rev` still equals the `rev` this device last pulled (compare-and-swap).
- If the server moved on, the app pulls and does a three-way merge by item `id` (last synced copy, local, server). Local-only edits are never thrown away.
- Other devices get changes through Supabase Realtime, a 4-second timer, and on focus/online.
- `user_data_history` keeps snapshots (on shrink, rev going backward, delete, and once a minute while editing). A nightly job prunes them.
- Every reminder can follow up until you press a button, its cutoff time passes, or its reason is gone (settings: "Keep reminding me" on each reminder, plus the global switch and daily cap). Follow-ups also run in the background schedule, and a snoozed reminder is scheduled there too.
- Reminders belong to the user. One device's sync replaces the pending reminders of all that user's devices, so an old device cannot send stale reminders.
- If `config.js` is left blank, the app runs local-only (no login).
