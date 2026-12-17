do $$
declare
  actor uuid := gen_random_uuid();
  saved public.telemetry_events%rowtype;
begin
  insert into public.users(id,display_name) values(actor,'Guest');
  insert into public.telemetry_events(event_kind,name,message,platform,actor_user_id,metadata,stack_trace)
  values ('error','log.error','Fetch event by code error','ios',actor,'{"joinCode":"X4Y5Z6","error":{"message":"X4Y5Z6"}}','X4Y5Z6')
  returning * into saved;
  assert saved.metadata='{}'::jsonb and saved.stack_trace is null;
  insert into public.telemetry_events(event_kind,name,message,platform,actor_user_id,metadata)
  values ('error','log.error','Event lookup failed','android',actor,'{"code":"X4Y5Z6"}')
  returning * into saved;
  assert saved.metadata='{}'::jsonb;
  insert into public.telemetry_events(event_kind,name,message,platform,actor_user_id,metadata)
  values ('error','log.error','Other failure','android',actor,'{"status":404}')
  returning * into saved;
  assert saved.metadata='{"status":404}'::jsonb;
end;
$$;
