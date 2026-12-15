alter table public.stories
  add column if not exists cover_path text,
  add column if not exists cover_bytes bigint not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'stories_cover_path_ownership'
      and conrelid = 'public.stories'::regclass
  ) then
    alter table public.stories
      add constraint stories_cover_path_ownership
      check (
        cover_path is null
        or cover_path ~ ('^' || author_id::text || '/' || id::text || '\.(jpg|png)$')
      );
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'stories_cover_bytes_limit'
      and conrelid = 'public.stories'::regclass
  ) then
    alter table public.stories
      add constraint stories_cover_bytes_limit
      check (cover_bytes between 0 and 3145728);
  end if;
end
$$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('story-covers', 'story-covers', true, 3145728, array['image/jpeg', 'image/png'])
on conflict (id) do update
set name = excluded.name,
    public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

create or replace function public.prepare_storyon_cover_bytes()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, storage, pg_temp
as $$
declare
  actual_size bigint;
  actual_owner text;
  actual_mime text;
begin
  if new.cover_path is null then
    new.cover_bytes := 0;
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.cover_bytes := 3145728;
    return new;
  end if;

  if new.cover_path is distinct from old.cover_path then
    new.cover_bytes := 3145728;
    return new;
  end if;

  select nullif((o.metadata->>'size')::bigint, 0), o.owner_id, o.metadata->>'mimetype'
    into actual_size, actual_owner, actual_mime
  from storage.objects o
  where o.bucket_id = 'story-covers'
    and o.name = new.cover_path;

  if actual_size is null
     or actual_size > 3145728
     or actual_owner is distinct from new.author_id::text
     or actual_mime not in ('image/jpeg', 'image/png')
     or (new.cover_path like '%.jpg' and actual_mime <> 'image/jpeg')
     or (new.cover_path like '%.png' and actual_mime <> 'image/png') then
    raise exception 'Storyon cover file is missing or invalid';
  end if;

  new.cover_bytes := actual_size;
  return new;
end;
$$;
revoke all on function public.prepare_storyon_cover_bytes() from public, anon, authenticated;

drop trigger if exists stories_prepare_cover_bytes on public.stories;
create trigger stories_prepare_cover_bytes
  before insert or update of cover_path, cover_bytes on public.stories
  for each row execute function public.prepare_storyon_cover_bytes();

create or replace function public.maintain_storyon_storage_usage()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  current_bytes bigint;
  previous_bytes bigint := 0;
  next_bytes bigint := 0;
  resulting_bytes bigint;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    previous_bytes := octet_length(old.title) + octet_length(old.content)
      + octet_length(old.author_name) + coalesce(old.cover_bytes, 0) + 128;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    next_bytes := octet_length(new.title) + octet_length(new.content)
      + octet_length(new.author_name) + coalesce(new.cover_bytes, 0) + 128;
  end if;

  select used_bytes into current_bytes
  from public.storyon_storage_usage where singleton = true for update;
  resulting_bytes := greatest(0, coalesce(current_bytes, 0) - previous_bytes + next_bytes);
  if resulting_bytes > 1073741824 then
    raise exception 'Storyon server storage limit (1 GiB) reached';
  end if;
  update public.storyon_storage_usage set used_bytes = resulting_bytes where singleton = true;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function public.maintain_storyon_storage_usage() from public, anon, authenticated;

update public.storyon_storage_usage
set used_bytes = coalesce((
  select sum(octet_length(title) + octet_length(content) + octet_length(author_name) + cover_bytes + 128)
  from public.stories
), 0)
where singleton = true;

drop policy if exists "Storyon covers are public" on storage.objects;
create policy "Storyon covers are public"
  on storage.objects for select to public
  using (bucket_id = 'story-covers');

drop policy if exists "Storyon writers upload their reserved cover" on storage.objects;
create policy "Storyon writers upload their reserved cover"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'story-covers'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and exists (
      select 1 from public.stories s
      where s.cover_path = name
        and s.author_id = (select auth.uid())
        and s.cover_bytes = 3145728
        and s.expires_at > now()
    )
  );

drop policy if exists "Storyon writers delete their own covers" on storage.objects;
create policy "Storyon writers delete their own covers"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'story-covers'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create table if not exists public.storyon_cover_deletion_queue (
  path text primary key,
  enqueued_at timestamptz not null default now()
);
alter table public.storyon_cover_deletion_queue enable row level security;
revoke all on public.storyon_cover_deletion_queue from public, anon, authenticated;
grant select, delete on public.storyon_cover_deletion_queue to service_role;

create or replace function public.delete_expired_storyon_stories()
returns bigint
language plpgsql
security definer
set search_path = pg_catalog, public, storage, pg_temp
as $$
declare
  removed bigint;
begin
  insert into public.storyon_cover_deletion_queue (path)
  select s.cover_path
  from public.stories s
  where s.expires_at <= now()
    and s.cover_path is not null
    and exists (
      select 1 from storage.objects o
      where o.bucket_id = 'story-covers' and o.name = s.cover_path
    )
  on conflict (path) do nothing;

  delete from public.stories where expires_at <= now();
  get diagnostics removed = row_count;
  return removed;
end;
$$;
revoke all on function public.delete_expired_storyon_stories() from public, anon, authenticated;

create or replace function public.storyon_get_cron_secret()
returns text
language sql
security definer
set search_path = pg_catalog, vault, pg_temp
as $$
  select decrypted_secret
  from vault.decrypted_secrets
  where name = 'STORYON_CRON_SECRET'
  limit 1
$$;
revoke all on function public.storyon_get_cron_secret() from public, anon, authenticated;
grant execute on function public.storyon_get_cron_secret() to service_role;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'STORYON_CRON_SECRET') then
    perform vault.create_secret(
      gen_random_uuid()::text || gen_random_uuid()::text,
      'STORYON_CRON_SECRET',
      'Storyon scheduled maintenance authentication'
    );
  end if;
end
$$;

create extension if not exists pg_net with schema extensions;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public'
         and tablename = 'stories'
     ) then
    alter publication supabase_realtime add table public.stories;
  end if;
end
$$;

select cron.unschedule(jobid)
from cron.job
where jobname = 'storyon-maintenance-hourly';

select cron.schedule(
  'storyon-maintenance-hourly',
  '37 * * * *',
  $job$
    select net.http_post(
      url := 'https://jnavutjevxkqqrzexskc.supabase.co/functions/v1/storyon-reminders',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-storyon-cron-secret',
        (select decrypted_secret from vault.decrypted_secrets where name = 'STORYON_CRON_SECRET')
      ),
      body := '{}'::jsonb
    );
  $job$
);


