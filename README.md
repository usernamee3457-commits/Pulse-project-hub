# Pulse Project Hub

Track projects, chat, and stream — tasks, reminders, team chat and video links in one hub.
No account needed.

The app was rebuilt from a single-file prototype into a real project. Everything the original
page did still works, and the data now has a shared home: point it at Supabase and the whole
team sees the same board, chat and video list, updating live.

## Features

- **Overview** — completion %, active count, due-this-week, overdue, progress bar, per-owner split.
- **Tasks** — add (name, owner, due date, priority), complete, remove, search, filter by
  status and priority, overdue highlighting.
- **Reminders** — active tasks overdue or due within 7 days; "Remind" posts to team chat and
  raises a browser notification when permission is granted.
- **Videos** — YouTube/Vimeo links embed inline, direct video URLs play natively. Local file
  uploads play for the current session only.
- **Team chat** — shared messages with real timestamps.
- **17 background themes** — Old vintage is the default; choice is remembered per browser.
- **Background music** — generative Web Audio engine (lo-fi, ambient, classical, jazz, upbeat)
  with volume and mute. No audio files, nothing downloaded.
- **Share & remind** — copy a read-only share link with optional due dates/owners, download an
  `.ics` calendar file, enable browser reminders.
- **Data** — reset the hub; a badge in the header always shows whether data is shared or local.

## Storage modes

| Mode | When | Behaviour |
| --- | --- | --- |
| **Shared database** | `SUPABASE_URL` + `SUPABASE_ANON_KEY` are set | Tasks, chat and video links live in Supabase and sync live across everyone viewing the hub. |
| **This browser only** | keys not set | Same features, stored in `localStorage` on that device. |

The header badge and the footer always say which mode is active, so nobody is misled about
whether their team can see the data.

## Enable the shared database

1. Create a Supabase project.
2. Run [`supabase/schema.sql`](supabase/schema.sql) in the SQL editor. It creates
   `pulse_tasks`, `pulse_messages`, `pulse_videos`, their indexes, the shared access policies
   and adds the tables to Realtime.
3. In AppJet: **Settings → Environment variables** (or your own host's env), add:
   - `SUPABASE_URL` — the project URL
   - `SUPABASE_ANON_KEY` — the **public anon / publishable** key

`server.js` reads those at request time and passes them to the browser, so adding the keys
needs no rebuild. Build-time `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` also work if you
prefer to bake them in.

> Never put the Supabase **service role / secret** key in this app. The hub has no sign-in, so
> the public key is expected in the client; the RLS policies in `schema.sql` deliberately allow
> the `anon` role to read and write only these three hub tables. Do not store anything private
> in them, and revoke/adjust those policies before reusing the tables for anything sensitive.

## Develop

```bash
npm install
npm run dev        # http://localhost:5173
npm run typecheck  # tsc --noEmit
npm run build      # type-check + production bundle into dist/
```

## Run the production build

```bash
npm run build
npm start          # node server.js on $PORT (default 3000), /healthz for health
```

`server.js` is a small static server: hashed assets are cached immutably, `index.html` is
served `no-cache` with the runtime config injected, and unknown paths fall back to the SPA.
It binds `0.0.0.0`, which is what the container needs.

## Deploy

The included `Dockerfile` is a two-stage `node:26-alpine` build: the Vite bundle is built in
the first stage, and the second stage ships only `dist/`, `server.js` and the OS refresh, and
runs as the non-root `node` user on port 3000.

## Layout

```
index.html            app shell
server.js             production static server + runtime config
src/App.tsx           page layout, shared-view banner, reminder wiring
src/components/       Overview, TaskBoard, Reminders, Videos, Chat, Panels
src/lib/data.ts       storage layer (Supabase or localStorage)
src/lib/supabase.ts   client bootstrap and key discovery
src/lib/music.ts      generative Web Audio engine
src/lib/share.ts      share-link encode/decode
src/lib/ics.ts        calendar export
src/lib/notifications.ts
src/styles.css        layout + all 17 themes
supabase/schema.sql   tables, indexes, RLS policies, realtime
```
