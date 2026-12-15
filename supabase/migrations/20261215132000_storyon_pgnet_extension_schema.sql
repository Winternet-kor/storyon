do $$
declare
  installed_schema text;
begin
  select n.nspname into installed_schema
  from pg_extension e
  join pg_namespace n on n.oid = e.extnamespace
  where e.extname = 'pg_net';

  if installed_schema = 'public' then
    drop extension pg_net;
    create extension pg_net with schema extensions;
  end if;
end
$$;

