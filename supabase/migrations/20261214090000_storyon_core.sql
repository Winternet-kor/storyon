create table if not exists public.stories (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references auth.users(id) on delete cascade,
  author_name text not null default '?듬챸 ?묎?' check (char_length(author_name) <= 20),
  title text not null check (char_length(title) between 1 and 25),
  content text not null check (char_length(content) between 1 and 3000),
  genre text not null default '湲고?' check (genre in ('濡쒕㎤??,'?먰?吏','誘몄뒪?곕━','?쇱긽','湲고?')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '30 days'),
  reminder_sent_at timestamptz,
  constraint stories_expiry_window check (expires_at <= created_at + interval '30 days' + interval '1 minute')
);

create index if not exists stories_created_at_idx on public.stories (created_at desc);
create index if not exists stories_expiry_idx on public.stories (expires_at);
alter table public.stories enable row level security;

create policy "Anyone can read live stories" on public.stories
  for select using (expires_at > now());
create policy "Signed-in writers can publish" on public.stories
  for insert to authenticated with check (auth.uid() = author_id);
create policy "Writers can update their stories" on public.stories
  for update to authenticated using (auth.uid() = author_id) with check (auth.uid() = author_id);
create policy "Writers can delete their stories" on public.stories
  for delete to authenticated using (auth.uid() = author_id);

create or replace function public.enforce_storyon_storage_limit()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare total_bytes bigint;
begin
  perform pg_advisory_xact_lock(7291042026);
  select coalesce(sum(octet_length(title) + octet_length(content) + octet_length(author_name)), 0)
    into total_bytes from public.stories
    where id <> coalesce(new.id, '00000000-0000-0000-0000-000000000000'::uuid);
  total_bytes := total_bytes + octet_length(new.title) + octet_length(new.content) + octet_length(new.author_name);
  if total_bytes > 1073741824 then
    raise exception 'Storyon server storage limit (1 GiB) reached';
  end if;
  return new;
end;
$$;

drop trigger if exists stories_storage_limit on public.stories;
create trigger stories_storage_limit before insert or update on public.stories
  for each row execute function public.enforce_storyon_storage_limit();

create or replace function public.delete_expired_storyon_stories()
returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare removed bigint;
begin
  delete from public.stories where expires_at <= now();
  get diagnostics removed = row_count;
  return removed;
end;
$$;
revoke all on function public.delete_expired_storyon_stories() from public, anon, authenticated;

create extension if not exists pg_cron with schema extensions;
select cron.unschedule(jobid) from cron.job where jobname = 'storyon-delete-expired';
select cron.schedule('storyon-delete-expired', '17 * * * *', 'select public.delete_expired_storyon_stories();');

grant select, insert, update, delete on public.stories to authenticated;
grant select on public.stories to anon;

