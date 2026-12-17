do $$
declare
  owner uuid := gen_random_uuid();
  old_subject uuid := gen_random_uuid();
  new_subject uuid := gen_random_uuid();
  other_subject uuid := gen_random_uuid();
  album uuid := gen_random_uuid();
begin
  insert into auth.users(id) values(old_subject),(new_subject),(other_subject);
  insert into public.users(id,auth_user_id,display_name) values(owner,old_subject,'Owner');
  insert into public.user_private_data(user_id,device_id) values(owner,'device-0123456789abcdef');
  insert into public.events(id,created_by_user_id,title,join_code,starts_at,ends_at,expires_at)
    values(album,owner,'Album','RECOV1',now(),now()+interval '1 day',now()+interval '15 days');
  insert into public.event_participants(event_id,user_id,role) values(album,owner,'host');
  perform set_config('request.jwt.claims','{"role":"authenticated"}',true);

  perform set_config('test.uid',other_subject::text,true);
  set local role authenticated;
  assert public.recover_profile('device-ffffffffffffffff') is null;
  assert public.recover_profile('short') is null;
  assert public.recover_profile(null) is null;
  assert not public.is_event_participant(album);
  reset role;

  perform set_config('test.uid',old_subject::text,true);
  set local role authenticated;
  assert public.recover_profile('device-0123456789abcdef') is null;
  reset role;
  assert (select auth_user_id = old_subject from public.users where id = owner);

  perform set_config('test.uid',new_subject::text,true);
  set local role authenticated;
  assert public.recover_profile('device-0123456789abcdef') = owner;
  assert public.current_user_profile_id() = owner;
  assert public.is_event_participant(album);
  assert public.recover_profile('device-0123456789abcdef') is null;
  reset role;

  perform set_config('test.uid',old_subject::text,true);
  set local role authenticated;
  assert public.current_user_profile_id() is null;
  assert not public.is_event_participant(album);
  reset role;
  assert (select count(*) = 1 from public.users where id = owner and auth_user_id = new_subject);

  perform set_config('test.uid','',true);
  set local role anon;
  begin
    perform public.recover_profile('device-0123456789abcdef');
    raise exception 'anon could call recover_profile';
  exception when insufficient_privilege then null;
  end;
  reset role;
end;
$$;
