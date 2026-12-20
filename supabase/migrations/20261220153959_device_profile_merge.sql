create or replace function public.merge_profiles(p_from uuid, p_into uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
	v_row public.event_participants%rowtype;
	v_existing_role text;
begin
	if p_from is null or p_into is null or p_from = p_into then
		return;
	end if;

	insert into public.event_removed_guests (event_id, user_id)
	select r.event_id, p_into from public.event_removed_guests r where r.user_id = p_from
	on conflict do nothing;

	update public.events
	set created_by_user_id = p_into
	where created_by_user_id = p_from and deletion_claimed_at is null;

	for v_row in select * from public.event_participants where user_id = p_from loop
		delete from public.event_participants where id = v_row.id;

		select ep.role::text into v_existing_role
		from public.event_participants ep
		where ep.event_id = v_row.event_id and ep.user_id = p_into;

		if v_existing_role is not null and (v_existing_role = 'host' or v_row.role::text <> 'host') then
			continue;
		end if;

		if v_row.role::text <> 'host' and exists (
			select 1 from public.event_removed_guests r
			where r.event_id = v_row.event_id and r.user_id = p_into
		) then
			continue;
		end if;

		delete from public.event_participants
		where event_id = v_row.event_id and user_id = p_into;

		insert into public.event_participants
			(event_id, user_id, role, nickname, joined_at, no_photos_to_upload, last_reminder_sent_at)
		values
			(v_row.event_id, p_into, v_row.role, v_row.nickname, v_row.joined_at,
			 v_row.no_photos_to_upload, v_row.last_reminder_sent_at);
	end loop;

	delete from public.event_removed_guests where user_id = p_from;

	update public.media_items set uploaded_by_user_id = p_into where uploaded_by_user_id = p_from;
	update public.event_pass_redemptions set user_id = p_into where user_id = p_from;
	update public.event_deletion_receipts set owner_id = p_into where owner_id = p_from;
end;
$$;

revoke execute on function public.merge_profiles(uuid, uuid) from public, anon, authenticated;

create or replace function public.claim_device_id()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
	v_holder uuid;
begin
	if new.device_id is null then
		return new;
	end if;
	if tg_op = 'UPDATE' and new.device_id is not distinct from old.device_id then
		return new;
	end if;

	select d.user_id into v_holder
	from public.user_private_data d
	where d.device_id = new.device_id and d.user_id <> new.user_id;

	if v_holder is null then
		return new;
	end if;

	begin
		perform public.merge_profiles(v_holder, new.user_id);
		update public.user_private_data set device_id = null where user_id = v_holder;
	exception when others then
		raise warning 'claim_device_id merge failed for %: %', new.user_id, sqlerrm;
		new.device_id := case when tg_op = 'UPDATE' then old.device_id else null end;
	end;

	return new;
end;
$$;

revoke execute on function public.claim_device_id() from public, anon, authenticated;

drop trigger if exists claim_device_id on public.user_private_data;
create trigger claim_device_id
	before insert or update of device_id on public.user_private_data
	for each row execute function public.claim_device_id();
