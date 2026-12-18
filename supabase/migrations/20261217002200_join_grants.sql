create table if not exists public.event_join_grants (
	auth_user_id uuid not null,
	event_id uuid not null references public.events(id) on delete cascade,
	granted_at timestamptz not null default now(),
	primary key (auth_user_id, event_id)
);

alter table public.event_join_grants enable row level security;
revoke all on public.event_join_grants from anon, authenticated;

create or replace function public.has_join_grant(target_event_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
	select exists (
		select 1
		from public.event_join_grants g
		where g.auth_user_id = auth.uid()
			and g.event_id = target_event_id
			and g.granted_at > now() - interval '24 hours'
	);
$$;

revoke execute on function public.has_join_grant(uuid) from public, anon;
grant execute on function public.has_join_grant(uuid) to authenticated;

create or replace function public.get_event_preview(join_code_input text)
returns table(id uuid, title text, starts_at timestamp with time zone, ends_at timestamp with time zone, timezone text, join_code text, created_by_user_id uuid, status text, expires_at timestamp with time zone, created_at timestamp with time zone, updated_at timestamp with time zone, last_host_reminder_at timestamp with time zone, deletion_delayed_at timestamp with time zone, participant_count bigint, host_plan_id text, host_is_pro boolean, location text, dress_code text, details text, schedule jsonb)
language plpgsql
security definer
set search_path = public
as $$
declare
	v_event_id uuid;
begin
	if public.join_code_budget_spent() then
		raise exception 'too_many_attempts' using errcode = 'PT429';
	end if;

	select e.id into v_event_id
	from public.events e
	where e.join_code = upper(join_code_input)
		and (e.expires_at is null or e.expires_at > now())
	limit 1;

	if v_event_id is null then
		perform public.note_join_code_miss();
		return;
	end if;

	if auth.uid() is not null then
		insert into public.event_join_grants (auth_user_id, event_id)
		values (auth.uid(), v_event_id)
		on conflict (auth_user_id, event_id) do update set granted_at = now();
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
	where e.id = v_event_id;
end;
$$;

alter policy "Users can join events as themselves" on public.event_participants
	with check (
		user_id = public.current_user_profile_id()
		and (
			(role = 'guest' and public.can_join_event(event_id) and public.has_join_grant(event_id))
			or (role = 'host' and public.can_create_host_participation(event_id))
		)
	);
