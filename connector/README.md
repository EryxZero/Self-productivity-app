# Productivity app connector (MCP)

A small Cloudflare Worker that lets an LLM app (for example Claude) read, and optionally change, your tasks, notes, habits and today's plan.

## Write tools

On when `ALLOW_WRITES` in `wrangler.jsonc` is `"true"`: `add_task`, `update_task`, `set_active_task` (only when none is active), `add_scope`, `rename_scope`, `add_actionable`, `update_actionable`, `set_note`, `set_habit_done`, `add_habit`.

- No delete tools. Tasks can be archived.
- A save succeeds only if the data did not change since it was read (same `rev` check as the app).
- The old state is copied to `user_data_history` (reason `before_ai_write`) before every change. Note changes are kept in `item_notes_history`.
- Background reminders are rebuilt only when you open the app.
- The focus plan, reminder settings and categories cannot be changed.

## What the LLM can ask for

| Tool | Returns |
| --- | --- |
| `get_overview` | Closed/Open list sizes, active task, today's focus, habits done, tasks untouched 21+ days |
| `get_active_task` | The active task with scopes, actionables, physical actions, "Done when", notes |
| `list_tasks` | Tasks with priority, category, progress, days untouched (filter by list, category, priority) |
| `get_task` | One task in full (pass its id or part of its name) |
| `get_today` | Today's habits with streaks, focus plan (estimate vs tracked), interruptions |
| `get_habits` | Habit history for the last N days (default 7, max 60) |
| `search` | Text search over names, actionables, "Done when" and notes |

## Set up (about 10 minutes)

1. **Find your user id.** Supabase dashboard > Authentication > Users > copy *User UID*. Paste it as `USER_ID` in `wrangler.jsonc`. Check `TIMEZONE` too.
2. **Deploy.**
   ```
   cd connector
   npm install
   npx wrangler login
   npx wrangler deploy
   ```
   Wrangler prints your address, like `https://productivity-mcp.<you>.workers.dev`.
3. **Set the two secrets.**
   ```
   openssl rand -hex 24              # makes a 48-character token; copy it
   npx wrangler secret put MCP_TOKEN
   npx wrangler secret put SUPABASE_SERVICE_KEY   # Project Settings > API > service_role
   ```
   The Worker refuses to answer if the token is shorter than 24 characters.
4. **Check it.**
   ```
   curl -X POST https://productivity-mcp.<you>.workers.dev/mcp/<TOKEN> \
     -H 'content-type: application/json' \
     -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
   ```
   You should see 17 tools (7 with writes off). A wrong token gives `401`.
5. **Add it to Claude.** Customize > Connectors > Add custom connector.
   - Address: `https://productivity-mcp.<you>.workers.dev/mcp/<TOKEN>`, authentication: **No sign-in**.
   - If your account shows **Request headers**, use the address `.../mcp` (no token) and add the header `Authorization` with value `Bearer <TOKEN>`. This is safer, because addresses leak more easily than headers.
6. **Try it.** "Read my active task and tell me which actionable is too vague." Or: "Look at my Closed list and tell me what to drop."

Claude calls your Worker from Anthropic's servers, so `localhost` will not work; the Worker must be deployed.

## Security, in plain words

- **The address is a password.** With the token in the URL, anyone who has it can read and change your tasks, notes and habits. Do not paste it in chats, screenshots or public repos.
- **Change the token:** `npx wrangler secret put MCP_TOKEN`, then remove the connector and add it again (connector login settings cannot be edited).
- **The service_role key bypasses row security.** It lives only as a Worker secret, never in the app or in git. Every query is filtered by `USER_ID`. `npm test` checks that read tools only send `GET` requests.
- **Private data leaves your account.** Whatever a tool returns is sent to the LLM provider you connected. Your notes may hold private details.
- Not exposed: reminder devices, sync history tables, your login, your anon key.

## Good to know

- Data is the **cloud copy**. A change made on your phone appears after the app syncs (a few seconds). Offline edits show up after the device reconnects. Every answer ends with the time of the last cloud save.
- "Today" uses `TIMEZONE`. If habits look one day off, fix that value and deploy again.
- Progress follows the app's rule: only the actionable checkbox counts, never the physical action.

## Development

```
npm test          # all checks with a fake Supabase, no network needed
npx wrangler dev  # run locally; put MCP_TOKEN and SUPABASE_SERVICE_KEY in .dev.vars
```
