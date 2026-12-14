create table if not exists public.storyon_storage_usage (
  singleton boolean primary key default true check (singleton),
  used_bytes bigint not null default 0 check (used_bytes >= 0)
);
revoke all on public.storyon_storage_usage from public, anon, authenticated;

insert into public.storyon_storage_usage (singleton, used_bytes)
select true, coalesce(sum(octet_length(title) + octet_length(content) + octet_length(author_name) + 128), 0)
from public.stories
on conflict (singleton) do update set used_bytes = excluded.used_bytes;

drop trigger if exists stories_storage_limit on public.stories;
drop function if exists public.enforce_storyon_storage_limit();

create or replace function public.maintain_storyon_storage_usage()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  current_bytes bigint;
  previous_bytes bigint := 0;
  next_bytes bigint := 0;
  resulting_bytes bigint;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    previous_bytes := octet_length(old.title) + octet_length(old.content) + octet_length(old.author_name) + 128;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    next_bytes := octet_length(new.title) + octet_length(new.content) + octet_length(new.author_name) + 128;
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

create trigger stories_storage_usage
  after insert or update or delete on public.stories
  for each row execute function public.maintain_storyon_storage_usage();

