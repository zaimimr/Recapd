create table if not exists public.event_pass_redemptions (
	transaction_id text primary key,
	event_id uuid references public.events(id) on delete set null,
	user_id uuid references public.users(id) on delete set null,
	redeemed_at timestamptz not null default now()
);

alter table public.event_pass_redemptions enable row level security;
revoke all on table public.event_pass_redemptions from public, anon, authenticated;

insert into public.event_pass_redemptions (transaction_id, event_id, user_id, redeemed_at)
select e.event_pass_transaction_id, e.id, e.created_by_user_id, coalesce(e.event_pass_at, now())
from public.events e
where e.event_pass_transaction_id is not null
on conflict (transaction_id) do nothing;

create or replace function public.redeem_event_pass(
	p_event_id uuid,
	p_user_id uuid,
	p_transaction_ids text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
	v_pass_at timestamptz;
	v_expires_at timestamptz;
	v_transaction text;
	v_claimed text;
begin
	select e.event_pass_at, e.expires_at into v_pass_at, v_expires_at
	from public.events e
	where e.id = p_event_id
	for update;

	if not found then
		return jsonb_build_object('status', 'event_not_found');
	end if;

	if v_pass_at is not null then
		return jsonb_build_object('status', 'already_active', 'expires_at', v_expires_at);
	end if;

	foreach v_transaction in array coalesce(p_transaction_ids, '{}') loop
		insert into public.event_pass_redemptions (transaction_id, event_id, user_id)
		values (v_transaction, p_event_id, p_user_id)
		on conflict (transaction_id) do nothing;
		if found then
			v_claimed := v_transaction;
			exit;
		end if;
	end loop;

	if v_claimed is null then
		return jsonb_build_object('status', 'no_unused_purchase');
	end if;

	update public.events e
	set event_pass_at = now(),
		event_pass_transaction_id = v_claimed,
		expires_at = greatest(e.expires_at, e.ends_at + interval '60 days')
	where e.id = p_event_id
	returning e.expires_at into v_expires_at;

	return jsonb_build_object('status', 'activated', 'expires_at', v_expires_at);
end;
$$;

revoke execute on function public.redeem_event_pass(uuid, uuid, text[]) from public, anon, authenticated;
grant execute on function public.redeem_event_pass(uuid, uuid, text[]) to service_role;
