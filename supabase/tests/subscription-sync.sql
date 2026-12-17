do $$
declare
  member uuid := gen_random_uuid();
  subject uuid := gen_random_uuid();
begin
  insert into auth.users(id) values(subject);
  insert into public.users(id,auth_user_id,display_name) values(member,subject,'Member');
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  set local role service_role;
  assert public.apply_subscription_sync(member,'pro','2026-12-10T10:00:00Z','2027-01-10T10:00:00Z','ios');
  assert not public.apply_subscription_sync(member,'free','2026-12-09T10:00:00Z',null,null);
  assert not public.apply_subscription_sync(gen_random_uuid(),'pro','2026-12-10T10:00:00Z',null,'ios');
  reset role;
  assert (select subscription_tier = 'pro' from public.users where id = member);
  assert (select subscription_expires_at = '2027-01-10T10:00:00Z' and subscription_platform = 'ios'
    from public.user_private_data where user_id = member);
  set local role service_role;
  assert public.apply_subscription_sync(member,'free','2026-12-11T10:00:00Z','2026-12-11T09:00:00Z',null);
  reset role;
  assert (select subscription_tier = 'free' from public.users where id = member);
  assert (select subscription_platform is null from public.user_private_data where user_id = member);
  perform set_config('request.jwt.claims','{"role":"authenticated"}',true);
  set local role authenticated;
  begin
    perform public.apply_subscription_sync(member,'pro',now(),null,'ios');
    raise exception 'client could set its own tier';
  exception when insufficient_privilege then null;
  end;
  reset role;
end;
$$;
