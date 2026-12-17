create or replace function public.recover_profile(p_device_id text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
	v_subject uuid := auth.uid();
	v_profile uuid;
begin
	if v_subject is null or p_device_id is null or length(p_device_id) < 16 then
		return null;
	end if;

	if exists (select 1 from public.users where auth_user_id = v_subject) then
		return null;
	end if;

	select d.user_id into v_profile
	from public.user_private_data d
	where d.device_id = p_device_id;

	if v_profile is null then
		return null;
	end if;

	update public.users set auth_user_id = v_subject where id = v_profile;
	return v_profile;
end;
$$;

revoke execute on function public.recover_profile(text) from public, anon;
grant execute on function public.recover_profile(text) to authenticated;
