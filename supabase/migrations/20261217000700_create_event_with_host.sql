create or replace function public.create_event_with_host(p_event jsonb)
returns uuid
language plpgsql
set search_path = public
as $$
declare
	v_id uuid := (p_event->>'id')::uuid;
	v_owner uuid := public.current_user_profile_id();
begin
	if v_id is null or v_owner is null then
		raise exception 'invalid_request' using errcode = '22023';
	end if;

	if not public.can_create_host_participation(v_id) then
		insert into public.events (
			id, title, starts_at, ends_at, timezone, join_code, created_by_user_id,
			location, dress_code, details, schedule
		)
		values (
			v_id,
			p_event->>'title',
			(p_event->>'starts_at')::timestamptz,
			(p_event->>'ends_at')::timestamptz,
			coalesce(p_event->>'timezone', 'UTC'),
			p_event->>'join_code',
			v_owner,
			p_event->>'location',
			p_event->>'dress_code',
			p_event->>'details',
			coalesce(nullif(p_event->'schedule', 'null'::jsonb), '[]'::jsonb)
		);
	end if;

	if not public.is_event_participant(v_id) then
		insert into public.event_participants (event_id, user_id, role)
		values (v_id, v_owner, 'host');
	end if;

	return v_id;
end;
$$;

revoke execute on function public.create_event_with_host(jsonb) from public, anon;
grant execute on function public.create_event_with_host(jsonb) to authenticated;
