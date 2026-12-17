do $$
declare
  host uuid := gen_random_uuid();
  subject uuid := gen_random_uuid();
  fresh_album uuid := gen_random_uuid();
  old_album uuid := gen_random_uuid();
  legacy_album uuid := gen_random_uuid();
  kept_album uuid := gen_random_uuid();
  result jsonb;
begin
  insert into auth.users(id) values(subject);
  insert into public.users(id,auth_user_id,display_name) values(host,subject,'Host');
  insert into public.events(id,created_by_user_id,title,join_code,starts_at,ends_at,expires_at) values
    (fresh_album,host,'Fresh','RFND01',now(),now()+interval '1 day',now()+interval '15 days'),
    (legacy_album,host,'Legacy','RFND03',now(),now()+interval '1 day',now()+interval '15 days'),
    (kept_album,host,'Kept','RFND04',now(),now()+interval '1 day',now()+interval '15 days');
  insert into public.events(id,created_by_user_id,title,join_code,starts_at,ends_at,expires_at,created_at) values
    (old_album,host,'Old','RFND02',now()-interval '31 days',now()-interval '30 days',now()+interval '1 day',now()-interval '40 days');
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  set local role service_role;
  assert public.redeem_event_pass(fresh_album,host,array['rc-a'],array['st-a'])->>'status' = 'activated';
  assert public.redeem_event_pass(old_album,host,array['rc-o'],array['st-o'])->>'status' = 'activated';
  assert public.redeem_event_pass(legacy_album,host,array['rc-l'])->>'status' = 'activated';
  assert public.redeem_event_pass(kept_album,host,array['rc-k'],array['st-k'])->>'status' = 'activated';
  result := public.revoke_event_pass(array['st-a','st-a']);
  assert result = jsonb_build_object('status','revoked','events_revoked',1), result::text;
  result := public.revoke_event_pass(array['st-a']);
  assert result = jsonb_build_object('status','unchanged','events_revoked',0), result::text;
  assert public.revoke_event_pass(array['st-o'])->>'status' = 'revoked';
  assert public.revoke_event_pass(array['rc-l'])->>'status' = 'revoked';
  result := public.revoke_event_pass(array['st-never',null,'']);
  assert result = jsonb_build_object('status','recorded','events_revoked',0), result::text;
  assert public.revoke_event_pass(null)->>'status' = 'unchanged';
  assert public.redeem_event_pass(fresh_album,host,array['rc-a'],array['st-a'])->>'status' = 'no_unused_purchase';
  assert public.redeem_event_pass(fresh_album,host,array['rc-never'],array['st-never'])->>'status' = 'no_unused_purchase';
  assert public.redeem_event_pass(fresh_album,host,array['st-never'])->>'status' = 'no_unused_purchase';
  assert public.redeem_event_pass(fresh_album,host,array['rc-never','rc-new'],array['st-never','st-new'])->>'status' = 'activated';
  reset role;
  assert (select event_pass_transaction_id='rc-new' from public.events where id=fresh_album);
  assert (select event_pass_at is null and event_pass_transaction_id is null and expires_at=now()+interval '7 days'
    from public.events where id=old_album);
  assert (select event_pass_at is null and event_pass_transaction_id is null and expires_at=now()+interval '15 days'
    from public.events where id=legacy_album);
  assert (select event_pass_at is not null and event_pass_transaction_id='rc-k' and expires_at=now()+interval '61 days'
    from public.events where id=kept_album);
  assert (select count(*)=4 from public.event_pass_redemptions
    where refunded_at is not null and transaction_id in ('rc-a','rc-o','rc-l','st-never'));
  assert (select redeemed_at is null and event_id is null from public.event_pass_redemptions where transaction_id='st-never');
  assert (select count(*)=2 from public.event_pass_redemptions
    where refunded_at is null and transaction_id in ('rc-k','rc-new'));
  assert not exists (select 1 from public.event_pass_redemptions where transaction_id='rc-never');
  perform set_config('request.jwt.claims','{"role":"authenticated"}',true);
  set local role authenticated;
  begin
    perform public.revoke_event_pass(array['st-k']);
    raise exception 'client revoked directly';
  exception when insufficient_privilege then null;
  end;
  reset role;
end;
$$;
