create or replace function public.invoke_scheduled_function(function_name text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  project_url text;
  api_key text;
  secret text;
begin
  if function_name !~ '^[a-z0-9-]+$' then
    raise exception 'Invalid function name';
  end if;
  select decrypted_secret into project_url from vault.decrypted_secrets where name='project_url';
  select decrypted_secret into api_key from vault.decrypted_secrets where name='anon_key';
  select decrypted_secret into secret from vault.decrypted_secrets where name='cron_secret';
  if project_url is null or project_url !~ '^https://[a-z0-9]+\.supabase\.co$'
    or nullif(api_key,'') is null or nullif(secret,'') is null then
    raise warning 'Scheduled function % is not configured',function_name;
    return;
  end if;
  perform net.http_post(
    url := project_url || '/functions/v1/' || function_name,
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || api_key,
      'x-cron-secret', secret,
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb
  );
end;
$$;

revoke execute on function public.invoke_scheduled_function(text) from public,anon,authenticated;

select cron.schedule(
  'daily-upload-reminder',
  '0 * * * *',
  $$ select public.invoke_scheduled_function('daily-upload-reminder'); $$
);

select cron.schedule(
  'cleanup-expired-events',
  '0 3 * * *',
  $$ select public.invoke_scheduled_function('cleanup-expired-events'); $$
);

select cron.schedule(
  'cleanup-orphaned-storage',
  '0 4 * * 0',
  $$ select public.invoke_scheduled_function('cleanup-orphaned-storage'); $$
);

select cron.schedule(
  'host-invite-nudge',
  '30 * * * *',
  $$ select public.invoke_scheduled_function('host-invite-nudge'); $$
);
