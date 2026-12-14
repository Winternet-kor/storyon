## Storyon (스토리온) 
A new social networking platform developed by Winternet, where anyone can publish their own stories on a website!
Winternet 에서 개발한 누구나 자신이 쓴 소설을 웹사이트에 게시할수 있는 신규 소셜 네트워크!

-이 웹사이트는 영어와 한국어만 현재 지원하고 있습니다.

-이 웹사이트는 개발단계이며, Supabase 서버를 이용하기 때문에 서버 오류가 있을수 있습니다.

-이 웹사이트의 사용약관은 웹사이트 내 에서 확인해주시기 바랍니다.


---

# Storyon by Winternet

A Korean writing and reading site built with Vite and Supabase. The project is connected to the `Winternet-story` Supabase project. `npm install` then `npm run dev` starts the site.

Storyon is Winternet's social platform for sharing stories. The repository is under active development; the interface in this MVP is Korean-first.

## Supabase setup

The database migrations are applied to the connected project and checked in under `supabase/migrations/`. They create the public stories table, row-level access policies, title/body length checks, a serialized 1 GiB budget that includes estimated per-story row overhead, and an hourly deletion job for stories older than 30 days.

Set Supabase Auth email delivery to send a one-time code: in the email template, use `{{ .Token }}` instead of a magic-link URL. Configure a production SMTP provider and enable email sign-in in Auth settings. The frontend expects the Supabase URL and publishable key in `.env.local`.

## Ten-day email reminder

The Edge Function source is `supabase/functions/storyon-reminders/index.ts` and version 1 is deployed. Set these function secrets in Supabase: `STORYON_CRON_SECRET`, `RESEND_API_KEY`, and `STORYON_FROM_EMAIL`. Keep `STORYON_CRON_SECRET` private. Invoke the function once per day with `POST /functions/v1/storyon-reminders` and header `x-storyon-cron-secret: <STORYON_CRON_SECRET>`. The function and daily reminder logic are ready, but mail delivery will return an error until those secrets and a daily scheduler are configured. The 30-day database deletion job already runs hourly.

The authenticated `delete-account` Edge Function is deployed with JWT verification enabled. It permanently deletes the requesting account; the foreign key removes that user's server stories. The app asks for confirmation, then removes that author's cached copies from the current browser. Downloaded files and copies on other people's devices cannot be recalled.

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

The current layout is a working MVP. Before public launch, replace the privacy draft's service-contact placeholder with Winternet's legal name, responsible person, and contact details; confirm the retention and privacy request procedures. Configure the production sender domain and SMTP provider for authentication and reminders.

