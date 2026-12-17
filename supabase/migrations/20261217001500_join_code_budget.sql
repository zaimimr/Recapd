create table if not exists public.join_code_misses (
	client_hash text not null,
	bucket timestamptz not null,
	misses integer not null default 1,
	primary key (client_hash, bucket)
);

alter table public.join_code_misses enable row level security;
revoke all on table public.join_code_misses from public, anon, authenticated;

create or replace function public.join_code_client_hash()
returns text
language sql
stable
set search_path = public
as $$
	select encode(sha256(convert_to(address, 'UTF8')), 'hex')
	from (
		select nullif(current_setting('request.headers', true), '')::json ->> 'cf-connecting-ip' as address
	) request
	where address is not null and address <> '';
$$;

create or replace function public.join_code_budget_spent()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
	select coalesce(sum(m.misses), 0) >= 20
	from public.join_code_misses m
	where m.client_hash = public.join_code_client_hash()
		and m.bucket > now() - interval '10 minutes';
$$;

create or replace function public.note_join_code_miss()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
	v_client text := public.join_code_client_hash();
begin
	if v_client is null then
		return;
	end if;

	insert into public.join_code_misses (client_hash, bucket)
	values (v_client, date_trunc('minute', now()))
	on conflict (client_hash, bucket) do update set misses = public.join_code_misses.misses + 1;

	delete from public.join_code_misses where bucket < now() - interval '1 hour';
end;
$$;

revoke execute on function public.join_code_client_hash() from public, anon, authenticated;
revoke execute on function public.join_code_budget_spent() from public, anon, authenticated;
revoke execute on function public.note_join_code_miss() from public, anon, authenticated;

create or replace function public.get_event_preview(join_code_input text)
returns table(id uuid, title text, starts_at timestamptz, ends_at timestamptz, timezone text, join_code text, created_by_user_id uuid, status text, expires_at timestamptz, created_at timestamptz, updated_at timestamptz, last_host_reminder_at timestamptz, deletion_delayed_at timestamptz, participant_count bigint, host_plan_id text, host_is_pro boolean, location text, dress_code text, details text, schedule jsonb)
language plpgsql
security definer
set search_path = public
as $$
begin
	if public.join_code_budget_spent() then
		raise exception 'too_many_attempts' using errcode = 'PT429';
	end if;

	return query
	select
		e.id,
		e.title,
		e.starts_at,
		e.ends_at,
		e.timezone,
		e.join_code,
		null::uuid,
		e.status,
		e.expires_at,
		e.created_at,
		null::timestamptz,
		null::timestamptz,
		null::timestamptz,
		(select count(*) from public.event_participants ep where ep.event_id = e.id),
		public.event_host_plan_id(e.id),
		public.event_host_plan_id(e.id) = 'pro',
		e.location,
		e.dress_code,
		e.details,
		e.schedule
	from public.events e
	where e.join_code = upper(join_code_input)
		and (e.expires_at is null or e.expires_at > now())
	limit 1;

	if not found then
		perform public.note_join_code_miss();
	end if;
end;
$$;

create or replace function public.join_event_with_code(p_code text, p_nickname text default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
	v_user uuid := public.current_user_profile_id();
	v_event uuid;
begin
	if v_user is null or coalesce(p_code, '') = '' then
		raise exception 'invalid_request' using errcode = '22023';
	end if;

	if public.join_code_budget_spent() then
		raise exception 'too_many_attempts' using errcode = 'PT429';
	end if;

	select e.id into v_event from public.events e where e.join_code = upper(p_code);
	if v_event is null then
		perform public.note_join_code_miss();
		return null;
	end if;

	if public.is_event_participant(v_event) then
		return v_event;
	end if;

	perform 1 from public.events e where e.id = v_event for no key update;

	if not public.can_join_event(v_event) then
		raise exception 'event_full' using errcode = '42501';
	end if;

	insert into public.event_participants (event_id, user_id, role, nickname)
	values (v_event, v_user, 'guest', p_nickname)
	on conflict (event_id, user_id) do nothing;

	return v_event;
end;
$$;
