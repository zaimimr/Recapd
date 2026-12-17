do $$
declare
  host uuid := gen_random_uuid();
  host_subject uuid := gen_random_uuid();
  guest uuid := gen_random_uuid();
  guest_subject uuid := gen_random_uuid();
  leaver uuid := gen_random_uuid();
  leaver_subject uuid := gen_random_uuid();
  album uuid := gen_random_uuid();
begin
  insert into auth.users(id) values(host_subject),(guest_subject),(leaver_subject);
  insert into public.users(id,auth_user_id,display_name) values
    (host,host_subject,'Host'),(guest,guest_subject,'Guest'),(leaver,leaver_subject,'Leaver');
  insert into public.events(id,created_by_user_id,title,join_code,starts_at,ends_at,expires_at)
    values(album,host,'Album','KICK01',now(),now()+interval '1 day',now()+interval '15 days');
  insert into public.event_participants(event_id,user_id,role) values
    (album,host,'host'),(album,guest,'guest'),(album,leaver,'guest');
  perform set_config('request.jwt.claims','{"role":"authenticated"}',true);

  perform set_config('test.uid',leaver_subject::text,true);
  set local role authenticated;
  delete from public.event_participants where event_id=album and user_id=leaver;
  assert public.join_event_with_code('KICK01') = album;
  reset role;

  perform set_config('test.uid',host_subject::text,true);
  set local role authenticated;
  delete from public.event_participants where event_id=album and user_id=guest;
  reset role;
  assert (select count(*) = 1 from public.event_removed_guests where event_id=album and user_id=guest);

  perform set_config('test.uid',guest_subject::text,true);
  set local role authenticated;
  begin
    perform public.join_event_with_code('KICK01');
    raise exception 'removed guest rejoined with the code';
  exception when insufficient_privilege then
    assert sqlerrm = 'removed_by_host', sqlerrm;
  end;
  assert not public.is_event_participant(album);
  begin
    perform 1 from public.event_removed_guests;
    raise exception 'client could read the removal list';
  exception when insufficient_privilege then null;
  end;
  reset role;

  perform set_config('test.uid',host_subject::text,true);
  delete from public.events where id=album;
  assert (select count(*) = 0 from public.event_removed_guests);
  assert (select count(*) = 0 from public.event_participants where event_id=album);
  delete from public.users where id=leaver;
end;
$$;
