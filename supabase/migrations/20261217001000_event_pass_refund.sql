alter table public.event_pass_redemptions
	add column if not exists store_transaction_id text,
	add column if not exists refunded_at timestamptz,
	alter column redeemed_at drop not null;

create index if not exists event_pass_redemptions_store_transaction_id_idx
	on public.event_pass_redemptions (store_transaction_id);

drop function if exists public.redeem_event_pass(uuid, uuid, text[]);

create or replace function public.redeem_event_pass(
	p_event_id uuid,
	p_user_id uuid,
	p_transaction_ids text[],
	p_store_transaction_ids text[] default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
	v_pass_at timestamptz;
	v_expires_at timestamptz;
	v_index integer;
	v_transaction text;
	v_store_transaction text;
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

	for v_index in 1..coalesce(array_length(p_transaction_ids, 1), 0) loop
		v_transaction := p_transaction_ids[v_index];
		v_store_transaction := p_store_transaction_ids[v_index];
		continue when v_transaction is null;
		continue when exists (
			select 1
			from public.event_pass_redemptions r
			where r.refunded_at is not null
				and (r.transaction_id = v_store_transaction or r.store_transaction_id = v_store_transaction)
		);
		insert into public.event_pass_redemptions (transaction_id, store_transaction_id, event_id, user_id)
		values (v_transaction, v_store_transaction, p_event_id, p_user_id)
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

revoke execute on function public.redeem_event_pass(uuid, uuid, text[], text[]) from public, anon, authenticated;
grant execute on function public.redeem_event_pass(uuid, uuid, text[], text[]) to service_role;

create or replace function public.revoke_event_pass(p_transaction_ids text[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
	v_ids text[];
	v_refunded integer;
	v_recorded integer;
	v_events integer;
begin
	select coalesce(array_agg(distinct t.id), '{}') into v_ids
	from unnest(p_transaction_ids) as t(id)
	where t.id is not null and t.id <> '';

	update public.event_pass_redemptions r
	set refunded_at = now()
	where r.refunded_at is null
		and (r.transaction_id = any(v_ids) or r.store_transaction_id = any(v_ids));
	get diagnostics v_refunded = row_count;

	insert into public.event_pass_redemptions (transaction_id, store_transaction_id, redeemed_at, refunded_at)
	select t.id, t.id, null, now()
	from unnest(v_ids) as t(id)
	where not exists (
		select 1
		from public.event_pass_redemptions r
		where r.transaction_id = t.id or r.store_transaction_id = t.id
	)
	on conflict (transaction_id) do nothing;
	get diagnostics v_recorded = row_count;

	update public.events e
	set event_pass_at = null,
		event_pass_transaction_id = null,
		expires_at = least(
			e.expires_at,
			greatest(greatest(e.ends_at, e.created_at) + interval '14 days', now() + interval '7 days')
		)
	where e.deletion_claimed_at is null
		and e.event_pass_transaction_id in (
		select r.transaction_id
		from public.event_pass_redemptions r
		where r.refunded_at is not null
			and (r.transaction_id = any(v_ids) or r.store_transaction_id = any(v_ids))
	);
	get diagnostics v_events = row_count;

	return jsonb_build_object(
		'status', case when v_events > 0 then 'revoked' when v_refunded + v_recorded > 0 then 'recorded' else 'unchanged' end,
		'events_revoked', v_events
	);
end;
$$;

revoke execute on function public.revoke_event_pass(text[]) from public, anon, authenticated;
grant execute on function public.revoke_event_pass(text[]) to service_role;
