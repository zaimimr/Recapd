create or replace function public.serialize_event_admission()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
	v_limit integer;
begin
	perform 1 from public.events e where e.id = new.event_id for no key update;

	if new.role = 'guest' then
		v_limit := public.get_event_participant_limit(new.event_id);
		if v_limit is not null
			and not exists (
				select 1 from public.event_participants ep
				where ep.event_id = new.event_id and ep.user_id = new.user_id
			)
			and (
				select count(*) from public.event_participants ep
				where ep.event_id = new.event_id
			) >= v_limit then
			raise exception 'event_full' using errcode = '42501';
		end if;
	end if;

	return new;
end;
$$;

drop trigger if exists serialize_event_admission on public.event_participants;
create trigger serialize_event_admission
	before insert on public.event_participants
	for each row execute function public.serialize_event_admission();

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

	select e.id into v_event from public.events e where e.join_code = upper(p_code);
	if v_event is null then
		raise exception 'invalid_code' using errcode = 'P0002';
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

revoke execute on function public.serialize_event_admission() from public, anon, authenticated;
revoke execute on function public.join_event_with_code(text, text) from public, anon;
grant execute on function public.join_event_with_code(text, text) to authenticated;
