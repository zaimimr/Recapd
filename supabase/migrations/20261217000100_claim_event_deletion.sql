alter table public.events add column deletion_claimed_at timestamptz;

revoke delete on public.events from public, anon, authenticated;

create function public.guard_event_deletion_claim()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.deletion_claimed_at is not null then
    raise check_violation using message = 'Event deletion already started';
  end if;
  if new.deletion_claimed_at is not null and current_user in ('anon','authenticated') then
    raise insufficient_privilege using message = 'Cannot claim event deletion';
  end if;
  return new;
end;
$$;

create trigger guard_event_deletion_claim
before insert or update on public.events
for each row execute function public.guard_event_deletion_claim();

create table public.event_deletion_receipts (
  event_id uuid primary key,
  owner_id uuid not null references public.users(id) on delete cascade,
  deleted_at timestamptz not null default now()
);

alter table public.event_deletion_receipts enable row level security;
revoke all on public.event_deletion_receipts from public, anon, authenticated;

create or replace function public.extend_pro_host_events()
returns integer
language sql
security definer
set search_path = ''
as $$
  delete from public.event_deletion_receipts where deleted_at < now() - interval '7 days';
  with extended as (
    update public.events e
    set expires_at = now() + interval '30 days'
    from public.users u
    where u.id = e.created_by_user_id
      and u.subscription_tier = 'pro'
      and e.deletion_claimed_at is null
      and e.expires_at < now() + interval '3 days'
    returning e.id
  )
  select count(*)::integer from extended;
$$;

revoke all on function public.extend_pro_host_events() from public, anon, authenticated;
grant execute on function public.extend_pro_host_events() to service_role;

create function public.event_deletion_batch(p_event_id uuid, p_host_auth_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  album public.events%rowtype;
  bucket text;
  paths text[];
begin
  select * into album from public.events where id = p_event_id for update;
  if not found then
    if p_host_auth_id is not null and exists (
      select 1 from public.event_deletion_receipts r
      join public.users u on u.id = r.owner_id
      where r.event_id = p_event_id and u.auth_user_id = p_host_auth_id
    ) then
      return jsonb_build_object('state','deleted');
    end if;
    return jsonb_build_object('state', case when p_host_auth_id is null then 'skipped' else 'denied' end);
  end if;

  if p_host_auth_id is not null then
    if not exists (
      select 1 from public.event_participants ep
      join public.users u on u.id = ep.user_id
      where ep.event_id = album.id and ep.role = 'host'
        and u.id = album.created_by_user_id and u.auth_user_id = p_host_auth_id
    ) then
      return jsonb_build_object('state','denied');
    end if;
  elsif album.deletion_claimed_at is null and (
    album.expires_at is null or album.expires_at >= now()
    or exists (select 1 from public.users where id = album.created_by_user_id and subscription_tier = 'pro')
  ) then
    return jsonb_build_object('state','skipped');
  end if;

  if album.deletion_claimed_at is null then
    update public.events
    set deletion_claimed_at = now(), status = 'expired', expires_at = least(expires_at, now() - interval '1 second')
    where id = album.id;
  end if;

  foreach bucket in array array['event-photos','thumbnails'] loop
    select array(
      select o.name from storage.objects o
      where o.bucket_id = bucket and o.name like album.id::text || '/%'
      order by o.name limit 100
    ) into paths;
    if cardinality(paths) > 0 then
      return jsonb_build_object('state','pending','bucket',bucket,'paths',paths);
    end if;
  end loop;

  delete from public.events where id = album.id and deletion_claimed_at is not null;
  if not found then
    raise exception 'Event deletion failed';
  end if;
  insert into public.event_deletion_receipts(event_id,owner_id)
  values (album.id,album.created_by_user_id);
  return jsonb_build_object('state','deleted');
end;
$$;

revoke all on function public.event_deletion_batch(uuid,uuid) from public, anon, authenticated;
grant execute on function public.event_deletion_batch(uuid,uuid) to service_role;
