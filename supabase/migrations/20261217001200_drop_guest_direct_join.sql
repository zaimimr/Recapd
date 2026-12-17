drop policy if exists "Users can join events as themselves" on public.event_participants;
drop policy if exists "Hosts can add themselves to events they created" on public.event_participants;
create policy "Hosts can add themselves to events they created"
	on public.event_participants for insert
	with check (
		user_id = public.current_user_profile_id()
		and role = 'host'
		and public.can_create_host_participation(event_id)
	);
