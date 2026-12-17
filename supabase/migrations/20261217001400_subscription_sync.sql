create or replace function public.apply_subscription_sync(
	p_user_id uuid,
	p_tier text,
	p_synced_at timestamptz,
	p_expires_at timestamptz,
	p_platform text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
	update public.users
	set subscription_tier = p_tier,
		subscription_synced_at = p_synced_at
	where id = p_user_id
		and (subscription_synced_at is null or subscription_synced_at <= p_synced_at);

	if not found then
		return false;
	end if;

	insert into public.user_private_data (user_id, subscription_expires_at, subscription_platform)
	values (p_user_id, p_expires_at, p_platform)
	on conflict (user_id) do update
	set subscription_expires_at = excluded.subscription_expires_at,
		subscription_platform = excluded.subscription_platform;

	return true;
end;
$$;

revoke execute on function public.apply_subscription_sync(uuid, text, timestamptz, timestamptz, text) from public, anon, authenticated;
grant execute on function public.apply_subscription_sync(uuid, text, timestamptz, timestamptz, text) to service_role;
