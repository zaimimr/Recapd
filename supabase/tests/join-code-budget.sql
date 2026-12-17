do $$
declare
  host uuid := gen_random_uuid();
  host_subject uuid := gen_random_uuid();
  guest uuid := gen_random_uuid();
  guest_subject uuid := gen_random_uuid();
  live uuid := gen_random_uuid();
  gone uuid := gen_random_uuid();
  preview record;
  i integer;
begin
  insert into auth.users(id) values(host_subject),(guest_subject);
  insert into public.users(id,auth_user_id,display_name) values(host,host_subject,'Host'),(guest,guest_subject,'Guest');
  insert into public.events(id,created_by_user_id,title,join_code,starts_at,ends_at,expires_at) values
    (live,host,'Live','LIVE01',now(),now()+interval '1 day',now()+interval '15 days');
  insert into public.events(id,created_by_user_id,title,join_code,starts_at,ends_at,expires_at) values
    (gone,host,'Gone','GONE01',now()-interval '30 days',now()-interval '29 days',now()+interval '1 day');
  update public.events set expires_at = now() - interval '1 minute' where id = gone;
  insert into public.event_participants(event_id,user_id,role) values(live,host,'host');

  perform set_config('request.jwt.claims','{"role":"anon"}',true);
  perform set_config('request.headers','{"cf-connecting-ip":"203.0.113.7"}',true);
  set local role anon;
  select * into preview from public.get_event_preview('live01');
  assert preview.id = live and preview.participant_count = 1;
  assert preview.created_by_user_id is null and preview.updated_at is null;
  assert (select count(*) = 0 from public.get_event_preview('GONE01'));
  for i in 1..19 loop
    assert (select count(*) = 0 from public.get_event_preview('MISS'||i));
  end loop;
  begin
    perform public.get_event_preview('LIVE01');
    raise exception 'lookup allowed after the budget was spent';
  exception when sqlstate 'PT429' then null;
  end;
  reset role;
  assert (select sum(misses) = 20 and bool_and(client_hash <> '203.0.113.7') from public.join_code_misses);

  perform set_config('request.jwt.claims','{"role":"authenticated"}',true);
  perform set_config('test.uid',guest_subject::text,true);
  set local role authenticated;
  begin
    perform public.join_event_with_code('LIVE01');
    raise exception 'join allowed after the budget was spent';
  exception when sqlstate 'PT429' then null;
  end;
  perform set_config('request.headers','{"cf-connecting-ip":"203.0.113.8"}',true);
  assert public.join_event_with_code('NOPE00') is null;
  assert public.join_event_with_code('LIVE01') = live;
  begin
    perform public.note_join_code_miss();
    raise exception 'client could write misses';
  exception when insufficient_privilege then null;
  end;
  reset role;
  assert (select count(*) = 2 from public.join_code_misses);
  perform set_config('request.headers','',true);
end;
$$;
