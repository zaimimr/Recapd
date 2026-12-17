do $$
declare
  owner uuid := gen_random_uuid();
  subject uuid := gen_random_uuid();
  other uuid := gen_random_uuid();
  other_subject uuid := gen_random_uuid();
  album uuid := gen_random_uuid();
  payload jsonb;
begin
  insert into auth.users(id) values(subject),(other_subject);
  insert into public.users(id,auth_user_id,display_name) values(owner,subject,'Host'),(other,other_subject,'Other');
  payload := jsonb_build_object('id',album,'title','Retry','join_code','RTRY01',
    'starts_at',now(),'ends_at',now()+interval '1 day','timezone','Europe/Oslo','schedule',null);
  perform set_config('test.uid',subject::text,true);
  perform set_config('request.jwt.claims','{"role":"authenticated"}',true);
  set local role authenticated;
  assert public.create_event_with_host(payload) = album;
  assert public.create_event_with_host(payload) = album;
  assert public.create_event_with_host(payload || '{"join_code":"RTRY02"}') = album;
  reset role;
  assert (select count(*)=1 from public.events where id=album and created_by_user_id=owner
    and join_code='RTRY01' and timezone='Europe/Oslo' and schedule='[]'::jsonb and expires_at is not null);
  assert (select count(*)=1 from public.event_participants where event_id=album and user_id=owner and role='host');
  delete from public.event_participants where event_id=album;
  set local role authenticated;
  assert public.create_event_with_host(payload) = album;
  reset role;
  assert (select count(*)=1 from public.event_participants where event_id=album and role='host');
  perform set_config('test.uid',other_subject::text,true);
  set local role authenticated;
  begin
    perform public.create_event_with_host(payload);
    raise exception 'foreign replay accepted';
  exception when unique_violation then null;
  end;
  begin
    perform public.create_event_with_host(payload || jsonb_build_object('id',gen_random_uuid()));
    raise exception 'duplicate invitation code accepted';
  exception when unique_violation then null;
  end;
  begin
    perform public.create_event_with_host(payload - 'id');
    raise exception 'missing id accepted';
  exception when invalid_parameter_value then null;
  end;
  reset role;
  assert (select count(*)=1 from public.events where created_by_user_id in (owner,other));
  assert (select count(*)=1 from public.event_participants where event_id=album);
end;
$$;
