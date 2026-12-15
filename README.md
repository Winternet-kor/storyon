# Storyon by Winternet

Storyon is a Korean-first place to publish and read short stories. The site uses Vite, Supabase Auth, Postgres, Realtime, and Storage.

## Stories and cover images

- A title can contain up to 25 characters; a story can contain up to 3,000.
- Authors can type a story or import a `.txt` file.
- Optional covers accept `.jpg` and `.png` images up to 3 MiB. The browser checks the extension, MIME type, and file signature; Supabase Storage enforces the size and MIME limits too.
- Covers appear on story cards and in the reader. When automatic device saving is enabled, story text and cover images are cached in that browser's IndexedDB.
- Stories and covers remain on the server for 30 days. A scheduled job deletes expired stories; a private queue lets the maintenance function remove their Storage objects safely. The reminder function checks for works expiring in ten days.
- A signed-in reader can download a `.txt` copy. Browser storage can be cleared by the user or browser and is not a substitute for a permanent backup.
- Settings include a local-data action that clears this browser's cached stories and cover blobs, resets reading preferences, and turns automatic caching off. It preserves the signed-in session and server stories, leaves downloaded files alone, and disables automatic caching until the reader turns it back on.

## Authentication and email

Storyon uses Supabase Anonymous Sign-ins. In Supabase Auth, enable Anonymous Sign-Ins. Visitors start with one click and do not need an email address or password. Anonymous accounts stay in that browser; clearing its site data or switching devices makes the account unrecoverable.

The scheduled `storyon-reminders` Edge Function reads its shared request secret from Supabase Vault. Configure `RESEND_API_KEY` and `STORYON_FROM_EMAIL` as function secrets for reminder delivery. Anonymous accounts do not have an email address, so they cannot receive deletion reminders. The SQL migration schedules hourly expiry cleanup and reminder checks.

The `delete-account` Edge Function verifies the signed-in user's session, queues that user's covers for removal, then deletes the account. It allows the GitHub Pages origin and local Vite development origins.

## Supabase

Apply the SQL files in `supabase/migrations/` in order. They define the stories table and row-level policies, a serialized 1 GiB content budget that includes cover images, the public cover bucket, and scheduled expiry cleanup. The project used for deployment is in the Seoul region.

Copy `.env.example` to `.env.local` and set the Supabase project URL and publishable/anonymous browser key. Never put a service-role key or mail API secret in frontend code.

## Local development

```sh
npm ci
npm run dev
npm run build
```

The production bundle is written to `dist/`.

## Deployment

The public site is <https://winternet-kor.github.io/storyon/>. GitHub Actions builds and publishes GitHub Pages on pushes to `main`. Its workflow embeds the Supabase URL and publishable browser key; RLS protects database access.

## Device storage note

A website cannot silently create `C:\Program Files\Storyon` on visitors' computers. That path requires a separately distributed Windows installer and user approval. The browser app instead uses IndexedDB and provides explicit `.txt` downloads.

## Privacy

The privacy notice in the site describes the MVP's current data handling under Korean privacy law. Winternet should add its official privacy contact and data-request channel before a broader public launch.

