create table if not exists public.event_removed_guests (
	event_id uuid not null references public.events(id) on delete cascade,
	user_id uuid not null references public.users(id) on delete cascade,
	removed_at timestamptz not null default now(),
	primary key (event_id, user_id)
);

alter table public.event_removed_guests enable row level security;
revoke all on table public.event_removed_guests from public, anon, authenticated;

create or replace function public.record_guest_removal()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
	v_actor uuid := public.current_user_profile_id();
begin
	if v_actor is not null
		and v_actor <> old.user_id
		and exists (select 1 from public.events e where e.id = old.event_id)
		and exists (select 1 from public.users u where u.id = old.user_id) then
		insert into public.event_removed_guests (event_id, user_id)
		values (old.event_id, old.user_id)
		on conflict do nothing;
	end if;
	return old;
end;
$$;

drop trigger if exists record_guest_removal on public.event_participants;
create trigger record_guest_removal
	after delete on public.event_participants
	for each row execute function public.record_guest_removal();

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
		if exists (
			select 1 from public.event_removed_guests r
			where r.event_id = new.event_id and r.user_id = new.user_id
		) then
			raise exception 'removed_by_host' using errcode = '42501';
		end if;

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

revoke execute on function public.record_guest_removal() from public, anon, authenticated;
revoke execute on function public.serialize_event_admission() from public, anon, authenticated;
