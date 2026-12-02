# Daily Habit Tracker: Cloudflare + Supabase

Static app (`public/`) on Cloudflare, data in Supabase (email login, one row per user, realtime sync).
Works as an installable app (PWA) on desktop and mobile, and keeps working offline from a local cache.

## 1. Supabase (≈3 min)
1. Create a project at supabase.com.
2. **SQL Editor** → paste `supabase/schema.sql` → Run.
3. **Project Settings → API**: copy the *Project URL* and the *anon/publishable* key.
4. **Authentication → URL Configuration**: set *Site URL* to your final Cloudflare URL
   (add it under Redirect URLs too). Needed for the email-confirmation link.
   Optional: Authentication → Providers → Email → turn off "Confirm email" if it's just you.
5. Optional hardening once your account exists: Authentication → Sign In / Providers →
   disable "Allow new users to sign up".

## 2. Configure
Edit `public/config.js` and paste the URL and anon key. (Never the service_role key.)

## 3. Deploy to Cloudflare
**Option A: CLI (Workers static assets)**
```
npm i -g wrangler && wrangler login
wrangler deploy
```
**Option B: Cloudflare Pages**
```
wrangler pages deploy public --project-name daily-habit-tracker
```
or connect a Git repo in the dashboard (Workers & Pages → Create → Pages) with
build command empty and output directory `public`.

Open the URL → create account → sign in. On your phone use *Add to Home Screen* (iOS Share menu / Android Chrome menu).

## How sync works
- Whole app state is one JSONB row in `habit_state` (RLS: each user sees only their own).
- Every change is saved locally and pushed to Supabase after 400 ms.
- Other devices get changes via Supabase Realtime and re-pull on focus/online.
- Conflict rule is the original app's: highest `rev` (timestamp) wins.
- If `config.js` is left blank, the app runs local-only (no login).
