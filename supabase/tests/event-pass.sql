do $$
declare
  host uuid := gen_random_uuid();
  subject uuid := gen_random_uuid();
  first_album uuid := gen_random_uuid();
  second_album uuid := gen_random_uuid();
  third_album uuid := gen_random_uuid();
  result jsonb;
begin
  insert into auth.users(id) values(subject);
  insert into public.users(id,auth_user_id,display_name) values(host,subject,'Host');
  insert into public.events(id,created_by_user_id,title,join_code,starts_at,ends_at,expires_at) values
    (first_album,host,'One','PASS01',now(),now()+interval '1 day',now()+interval '15 days'),
    (second_album,host,'Two','PASS02',now(),now()+interval '1 day',now()+interval '15 days'),
    (third_album,host,'Three','PASS03',now(),now()+interval '1 day',now()+interval '15 days');
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  set local role service_role;
  result := public.redeem_event_pass(first_album,host,array['tx-1']);
  assert result->>'status' = 'activated', result::text;
  assert (result->>'expires_at')::timestamptz = now()+interval '61 days', result::text;
  assert public.redeem_event_pass(first_album,host,array['tx-1','tx-2'])->>'status' = 'already_active';
  assert public.redeem_event_pass(second_album,host,array['tx-1'])->>'status' = 'no_unused_purchase';
  assert public.redeem_event_pass(gen_random_uuid(),host,array['tx-2'])->>'status' = 'event_not_found';
  reset role;
  assert (select event_pass_at is null from public.events where id=second_album);
  delete from public.events where id=first_album;
  assert (select count(*)=1 and bool_and(event_id is null) from public.event_pass_redemptions where transaction_id='tx-1');
  set local role service_role;
  assert public.redeem_event_pass(second_album,host,array['tx-1'])->>'status' = 'no_unused_purchase';
  assert public.redeem_event_pass(second_album,host,array['tx-1','tx-2'])->>'status' = 'activated';
  assert public.redeem_event_pass(third_album,host,array['tx-1','tx-2'])->>'status' = 'no_unused_purchase';
  reset role;
  assert (select event_pass_transaction_id='tx-2' and event_pass_at is not null from public.events where id=second_album);
  assert (select count(*)=2 from public.event_pass_redemptions);
  perform set_config('request.jwt.claims','{"role":"authenticated"}',true);
  set local role authenticated;
  begin
    perform public.redeem_event_pass(third_album,host,array['tx-3']);
    raise exception 'client redeemed directly';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.event_pass_redemptions;
    raise exception 'client read the ledger';
  exception when insufficient_privilege then null;
  end;
  reset role;
end;
$$;
