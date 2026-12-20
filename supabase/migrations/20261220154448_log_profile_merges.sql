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
		return new;
	end;

	begin
		insert into public.telemetry_events
			(occurred_at, event_kind, severity, name, message, source, platform, actor_user_id, metadata)
		values
			(now(), 'error', 'warn', 'profile.merged',
			 'A new account on a known phone absorbed the previous account', 'database', 'web',
			 new.user_id, jsonb_build_object('from', v_holder, 'into', new.user_id));
	exception when others then
		raise warning 'claim_device_id telemetry failed: %', sqlerrm;
	end;

	return new;
end;
$$;
