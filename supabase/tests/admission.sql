do $$
declare
  host uuid := gen_random_uuid();
  host_subject uuid := gen_random_uuid();
  album uuid := gen_random_uuid();
  seats integer;
  guest uuid;
  subject uuid;
  last_subject uuid;
  i integer;
begin
  insert into auth.users(id) values(host_subject);
  insert into public.users(id,auth_user_id,display_name) values(host,host_subject,'Host');
  insert into public.events(id,created_by_user_id,title,join_code,starts_at,ends_at,expires_at)
    values(album,host,'Album','ADMIT1',now(),now()+interval '1 day',now()+interval '15 days');
  insert into public.event_participants(event_id,user_id,role) values(album,host,'host');
  seats := public.get_event_participant_limit(album);
  assert seats is not null and seats > 2;
  perform set_config('request.jwt.claims','{"role":"authenticated"}',true);
  for i in 1..seats loop
    guest := gen_random_uuid();
    subject := gen_random_uuid();
    insert into auth.users(id) values(subject);
    insert into public.users(id,auth_user_id,display_name) values(guest,subject,'Guest '||i);
    perform set_config('test.uid',subject::text,true);
    set local role authenticated;
    if i = 1 then
      begin
        insert into public.event_participants(event_id,user_id,role) values(album,guest,'guest');
        raise exception 'direct guest insert accepted';
      exception when insufficient_privilege then null;
      end;
      begin
        perform public.join_event_with_code('NOPE00');
        raise exception 'unknown code accepted';
      exception when no_data_found then null;
      end;
      assert public.join_event_with_code('admit1','G') = album;
      assert public.join_event_with_code('ADMIT1') = album;
      last_subject := subject;
    elsif i < seats then
      assert public.join_event_with_code('ADMIT1') = album;
    else
      begin
        perform public.join_event_with_code('ADMIT1');
        raise exception 'join past the cap accepted';
      exception when insufficient_privilege then null;
      end;
      begin
        insert into public.event_participants(event_id,user_id,role) values(album,guest,'guest');
        raise exception 'direct insert past the cap accepted';
      exception when insufficient_privilege then null;
      end;
    end if;
    reset role;
  end loop;
  assert (select count(*) = seats from public.event_participants where event_id=album);
  assert (select count(*) = 1 from public.event_participants ep join public.users u on u.id=ep.user_id
    where ep.event_id=album and u.auth_user_id=last_subject and ep.nickname='G');
  perform set_config('test.uid',last_subject::text,true);
  set local role authenticated;
  assert public.join_event_with_code('ADMIT1') = album;
  reset role;
end;
$$;
