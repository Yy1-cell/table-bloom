-- "When is everyone free?" on friends tables.
-- Each person at the table ticks the meal times that work for them; the app shows the time most people can make,
-- and the host confirms it with the existing set_schedule().

alter table public.table_members add column if not exists free_slots timestamptz[] not null default '{}';

-- Save my free times (replaces what I ticked before). Friends tables only, before the meal, people at the table only.
create or replace function public.set_my_times(p_table uuid, p_slots timestamptz[]) returns void
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.require_user();
  t public.dining_tables;
  clean timestamptz[];
begin
  select * into t from public.dining_tables where id = p_table;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  if not t.is_private or t.status not in ('open', 'full') or t.starts_at <= now() then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if not exists (select 1 from public.table_members m where m.table_id = p_table and m.user_id = me and m.status = 'joined') then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  -- only future times within the next 15 days, each once
  select coalesce(array_agg(s order by s), '{}') into clean
    from (select distinct s from unnest(coalesce(p_slots, '{}'::timestamptz[])) s
           where s > now() and s < now() + interval '15 days') x;
  if cardinality(clean) > 42 then raise exception 'bad_request' using errcode = '22023'; end if;
  update public.table_members set free_slots = clean where table_id = p_table and user_id = me;
end $$;
revoke all on function public.set_my_times(uuid, timestamptz[]) from public, anon;
grant execute on function public.set_my_times(uuid, timestamptz[]) to authenticated;

-- Who is free when, for the people at a friends table (only they can see it).
create or replace function public.list_times(p_table uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me uuid := public.require_user();
begin
  if not exists (select 1 from public.dining_tables d where d.id = p_table and d.is_private)
     or not exists (select 1 from public.table_members x where x.table_id = p_table and x.user_id = me and x.status = 'joined') then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'display_name', p.display_name, 'avatar_emoji', p.avatar_emoji,
                                        'slots', to_jsonb(m.free_slots)) order by m.joined_at)
      from public.table_members m join public.profiles p on p.id = m.user_id
     where m.table_id = p_table and m.status = 'joined'
  ), '[]'::jsonb);
end $$;
revoke all on function public.list_times(uuid) from public, anon;
grant execute on function public.list_times(uuid) to authenticated;
