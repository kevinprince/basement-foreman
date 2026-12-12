# Basement foreman

A small Cloudflare Worker that holds the renovation's to-do list, room-by-room checkoff list, photos and
materials. It has a web app for people and an MCP endpoint for Claude (or any MCP client).

- **D1** (SQLite) stores tasks, checklists, checkoff items, notes, materials and the change history.
- **R2** stores the photos.
- The web app is plain HTML/JS in `public/`, bundled into the Worker as text (see `rules` in `wrangler.jsonc`), so there is no separate asset upload.

## What's in it

| Thing | What it's for |
| --- | --- |
| Tasks | Title, description, status (to do / in progress / blocked / done / cancelled), room, trade, "blocked because", estimated and actual cost, dependencies ("can't start until…"), subtasks, notes |
| Checklists | Tick-box steps inside a task |
| Checkoff | Every outlet, switch, light, alarm, register and fixture per room, each ticked through **rough-in → inspected → finished** |
| Photos | Taken from a phone camera or uploaded, linked to a task, a checkoff item or a room. Claude can look at them. |
| Materials | Shopping list with quantity, price, vendor and status (needed / ordered / have / installed / returned) |
| Activity | Who changed what: you, Claude, or any other name an agent passes as `actor` |

## Who can get in

The site sits behind **Cloudflare Access** (team `myio`, Access app `basement-foreman`). People in the
**Home** Access group sign in with a one-time code sent to their email; the session lasts 30 days. Once signed
in, the browser needs no token, and changes are recorded under the person's email.

`/mcp` and `/mcp/*` are set as public paths on that app (destination `overrides` with `behavior: public`), so
Claude's connectors can reach them without signing in. The Worker still requires the access token there.

Your home IP addresses skip sign-in: a bypass policy on the Access app, plus the `TRUSTED_IPS` Worker secret
(comma-separated, the same addresses) so the web API lets those requests in without an Access identity. If your
home IP changes, update both: the policy in Zero Trust and `npx wrangler secret put TRUSTED_IPS`.

To let someone else in, add their email to the Home group in Zero Trust → Access → Groups. That group also
controls `rn-job-watch`.

The Worker checks the Access login itself (`src/access.ts`) using `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` in
`wrangler.jsonc`. When those aren't set, as in local dev, the web app asks for the access token instead.

## Connecting Claude

Live at **https://reno-tracker.myio.workers.dev**. The MCP endpoint is `https://reno-tracker.myio.workers.dev/mcp`. It needs the access token, sent one of two ways:

- **Claude Code:** `claude mcp add --transport http reno https://reno-tracker.myio.workers.dev/mcp --header "Authorization: Bearer <token>"`
- **Clients that can't send headers** (e.g. a claude.ai custom connector): use `https://reno-tracker.myio.workers.dev/mcp/<token>` as the URL.
  Treat that URL like a password.

Claude's tools: `get_overview`, `list_tasks`, `get_task`, `create_task(s)`, `update_task`, `delete_task`,
`add/remove_dependency`, `add_note`, `add_checklist_items`, `update/delete_checklist_item`,
`list_checkoff_items`, `checkoff_summary`, `add_checkoff_items`, `update_checkoff_item`, `tick_checkoff_stage`,
`delete_checkoff_item`, `list_photos`, `view_photo`, `update_photo`, `delete_photo`, `list_materials`,
`add/update/delete_material`, `recent_activity`, `list_values`.

## Running it locally

```bash
npm install
echo 'AUTH_TOKEN=dev-token' > .dev.vars
npm run migrate:local
npm run dev
```

Open http://localhost:8787 and sign in with `dev-token`.

The smoke test expects an empty local database. To reset it, delete `.wrangler/state` and run the migrations again.

```bash
npm test
```

## Deploying

```bash
npx wrangler r2 bucket create reno-photos
npm run migrate:remote
npm run deploy
openssl rand -hex 24 | npx wrangler secret put AUTH_TOKEN
```

Schema changes go in a new numbered file in `migrations/`.
