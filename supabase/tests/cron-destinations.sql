do $$
declare
  sent bigint;
begin
  assert not exists (select from cron.job where command ~ 'https?://');
  assert (select count(*) from cron.job where command ~ 'invoke_scheduled_function')=4;
  assert not has_function_privilege('authenticated','public.invoke_scheduled_function(text)','execute');
  assert not has_function_privilege('anon','public.invoke_scheduled_function(text)','execute');

  select count(*) into sent from net.requests;
  perform public.invoke_scheduled_function('host-invite-nudge');
  assert (select count(*) from net.requests)=sent+1;
  assert exists (
    select from net.requests
    where url='https://fixture.supabase.co/functions/v1/host-invite-nudge'
      and headers->>'x-cron-secret'='test' and headers->>'Authorization'='Bearer test'
  );

  begin
    perform public.invoke_scheduled_function('../other');
    raise exception 'invalid function name accepted';
  exception when raise_exception then
    if sqlerrm<>'Invalid function name' then raise; end if;
  end;

  update vault.decrypted_secrets set decrypted_secret='https://example.com' where name='project_url';
  perform public.invoke_scheduled_function('host-invite-nudge');
  delete from vault.decrypted_secrets where name='project_url';
  perform public.invoke_scheduled_function('host-invite-nudge');
  assert (select count(*) from net.requests)=sent+1;
  insert into vault.decrypted_secrets values ('project_url','https://fixture.supabase.co');
end;
$$;
