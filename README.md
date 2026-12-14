# Storyon by Winternet

A Korean writing and reading site built with Vite and Supabase. `npm ci` then `npm run dev` starts the site.

Storyon is Winternet's social platform for sharing stories. The repository is under active development; the interface in this MVP is Korean-first.

## Supabase setup

The database migrations are applied to the connected project and checked in under `supabase/migrations/`. They create the public stories table, row-level access policies, title/body length checks, a serialized 1 GiB budget that includes estimated per-story row overhead, and an hourly deletion job for stories older than 30 days.

Set Supabase Auth email delivery to send a one-time code: in the email template, use `{{ .Token }}` instead of a magic-link URL. Configure a production SMTP provider and enable email sign-in in Auth settings. The frontend expects the Supabase URL and publishable key in `.env.local`.

## Ten-day email reminder

The Edge Function source is `supabase/functions/storyon-reminders/index.ts`. Set these function secrets in Supabase: `STORYON_CRON_SECRET`, `RESEND_API_KEY`, and `STORYON_FROM_EMAIL`. Keep both API/cron keys private. Invoke the function once per day with `POST /functions/v1/storyon-reminders` and header `x-storyon-cron-secret: <STORYON_CRON_SECRET>`. The reminder logic is ready, but mail delivery requires those secrets and a daily scheduler. The 30-day database deletion job runs hourly.

The `delete-account` Edge Function allows the GitHub Pages origin and verifies the signed-in user inside the function before deleting the account. The public gateway entry point is needed for browser CORS preflight; the function rejects requests without a valid user session. Deletion removes the author's server stories and cached copies in the current browser. Downloaded files and copies on other people's devices cannot be recalled.

After storing the same `STORYON_CRON_SECRET` in Supabase Vault under that exact name, schedule reminders with:

```sql
select cron.schedule('storyon-reminders-daily', '0 0 * * *', $$
  select net.http_post(
    url := 'https://jnavutjevxkqqrzexskc.supabase.co/functions/v1/storyon-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-storyon-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'STORYON_CRON_SECRET')
    ),
    body := '{}'::jsonb
  );
$$);
```

## Device copy limits

The site caches stories in browser IndexedDB after a signed-in visitor loads the shelf and also offers a `.txt` download. Cached stories remain visible after their server copy expires, and the app shell can reopen offline after the first visit. Browsers cannot silently create `C:\Program Files\Storyon` on visitors' computers: websites do not have that filesystem permission. To guarantee that folder, distribute a signed Windows companion app/installer and ask for Windows administrator permission during installation. Browser cache can also be cleared by the user or browser.

## Local development

Copy `.env.example` to `.env.local` and add the Supabase publishable key. Run `npm install`, `npm run dev`, and `npm run build`. The production bundle is created in `dist/`.

## GitHub Pages deployment

The repository includes a manual-only workflow at `.github/workflows/pages.yml`; pushing source does not publish the site. In repository Settings → Pages, select **GitHub Actions** as the build source, then run **Deploy Storyon** from Actions → Run workflow. The workflow embeds the Supabase project URL and publishable browser key; publishable keys are designed for client use and protected by database RLS. Never put a service-role or secret key in frontend code. The expected address is `https://winternet-kor.github.io/storyon/` after the first successful workflow run.

Before inviting users, finish these launch requirements:

- Configure Supabase Auth to send OTP codes through a production SMTP provider and use `{{ .Token }}` in its email template.
- Configure the reminder function's `STORYON_CRON_SECRET`, `RESEND_API_KEY`, and `STORYON_FROM_EMAIL`, store the cron secret in Vault, and schedule the daily SQL job above.
- Replace the privacy draft placeholder with Winternet's actual legal/service contact and complete the privacy and data-request process.
- Confirm the exact site address and that public Pages hosting is acceptable.

The Windows `C:\Program Files\Storyon` location cannot be created by a website; it requires a separately distributed Windows installer with user approval. The browser app instead uses IndexedDB and offers explicit text downloads.
