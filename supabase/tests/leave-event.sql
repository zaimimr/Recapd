do $$
declare
  host uuid := gen_random_uuid();
  host_subject uuid := gen_random_uuid();
  keeper uuid := gen_random_uuid();
  keeper_subject uuid := gen_random_uuid();
  remover uuid := gen_random_uuid();
  remover_subject uuid := gen_random_uuid();
  outsider uuid := gen_random_uuid();
  outsider_subject uuid := gen_random_uuid();
  album uuid := gen_random_uuid();
  result jsonb;
begin
  insert into auth.users(id) values(host_subject),(keeper_subject),(remover_subject),(outsider_subject);
  insert into public.users(id,auth_user_id,display_name)
    values(host,host_subject,'Host'),(keeper,keeper_subject,'Keeper'),(remover,remover_subject,'Remover'),(outsider,outsider_subject,'Outsider');
  insert into public.events(id,created_by_user_id,title,join_code,starts_at,ends_at,expires_at)
    values(album,host,'Album','LEAVE1',now(),now()+interval '1 day',now()+interval '15 days');
  insert into public.event_participants(event_id,user_id,role)
    values(album,host,'host'),(album,keeper,'guest'),(album,remover,'guest');
  insert into public.media_items(event_id,uploaded_by_user_id,captured_at,media_type,storage_path,thumbnail_path,visibility)
    values(album,host,now(),'photo',album||'/'||host||'/h.jpg',null,'shared'),
          (album,keeper,now(),'photo',album||'/'||keeper||'/k.jpg',null,'shared'),
          (album,remover,now(),'photo',album||'/'||remover||'/a.jpg',album||'/'||remover||'/a_thumb.jpg','shared'),
          (album,remover,now(),'video',album||'/'||remover||'/b.mp4',null,'hidden');
  assert not has_function_privilege('anon','public.leave_event(uuid,boolean)','execute');
  perform set_config('request.jwt.claims','{"role":"authenticated"}',true);

  perform set_config('test.uid',outsider_subject::text,true);
  set local role authenticated;
  result := public.leave_event(album,true);
  reset role;
  assert result->>'status' = 'not_member';

  perform set_config('test.uid',host_subject::text,true);
  set local role authenticated;
  result := public.leave_event(album,true);
  reset role;
  assert result->>'status' = 'last_host';
  assert (select count(*) = 4 from public.media_items where event_id=album);
  assert (select count(*) = 3 from public.event_participants where event_id=album);

  perform set_config('test.uid',keeper_subject::text,true);
  set local role authenticated;
  result := public.leave_event(album);
  reset role;
  assert result->>'status' = 'left';
  assert jsonb_array_length(result->'storage_paths') = 0;
  assert (select count(*) = 1 from public.media_items where event_id=album and uploaded_by_user_id=keeper);
  assert not exists (select 1 from public.event_participants where event_id=album and user_id=keeper);

  perform set_config('test.uid',remover_subject::text,true);
  set local role authenticated;
  result := public.leave_event(album,true);
  reset role;
  assert result->>'status' = 'left';
  assert jsonb_array_length(result->'storage_paths') = 2;
  assert result->'thumbnail_paths' = jsonb_build_array(album||'/'||remover||'/a_thumb.jpg');
  assert not exists (select 1 from public.media_items where event_id=album and uploaded_by_user_id=remover);
  assert not exists (select 1 from public.event_participants where event_id=album and user_id=remover);
  assert (select count(*) = 2 from public.media_items where event_id=album);

  update public.event_participants set role='host' where event_id=album and user_id=host;
  insert into public.event_participants(event_id,user_id,role) values(album,outsider,'host');
  perform set_config('test.uid',host_subject::text,true);
  set local role authenticated;
  result := public.leave_event(album);
  reset role;
  assert result->>'status' = 'left';
  assert (select count(*) = 1 from public.event_participants where event_id=album);
end;
$$;
