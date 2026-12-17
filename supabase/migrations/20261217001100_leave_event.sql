create or replace function public.leave_event(p_event_id uuid, p_remove_media boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
	v_user uuid := (select u.id from public.users u where u.auth_user_id = auth.uid() limit 1);
	v_role text;
	v_storage_paths text[] := '{}';
	v_thumbnail_paths text[] := '{}';
begin
	perform 1 from public.events e where e.id = p_event_id for no key update;

	select ep.role into v_role from public.event_participants ep
	where ep.event_id = p_event_id and ep.user_id = v_user;
	if v_role is null then
		return jsonb_build_object('status', 'not_member');
	end if;

	if v_role = 'host' and (
		select count(*) from public.event_participants ep
		where ep.event_id = p_event_id and ep.role = 'host'
	) = 1 then
		return jsonb_build_object('status', 'last_host');
	end if;

	if p_remove_media then
		with removed as (
			delete from public.media_items m
			where m.event_id = p_event_id and m.uploaded_by_user_id = v_user
			returning m.storage_path, m.thumbnail_path
		)
		select coalesce(array_agg(storage_path), '{}'),
			coalesce(array_agg(thumbnail_path) filter (where thumbnail_path is not null), '{}')
		into v_storage_paths, v_thumbnail_paths
		from removed;
	end if;

	delete from public.event_participants ep
	where ep.event_id = p_event_id and ep.user_id = v_user;

	return jsonb_build_object(
		'status', 'left',
		'storage_paths', to_jsonb(v_storage_paths),
		'thumbnail_paths', to_jsonb(v_thumbnail_paths)
	);
end;
$$;

revoke execute on function public.leave_event(uuid, boolean) from public, anon;
grant execute on function public.leave_event(uuid, boolean) to authenticated;
