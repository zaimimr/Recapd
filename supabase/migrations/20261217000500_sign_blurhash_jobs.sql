create or replace function public.trigger_photo_blurhash()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  project_url text;
  api_key text;
  secret text;
  issued text := floor(extract(epoch from clock_timestamp()))::bigint::text;
begin
  if new.blurhash is not null or new.deleted_at is not null then
    return new;
  end if;
  select decrypted_secret into project_url from vault.decrypted_secrets where name='project_url';
  select decrypted_secret into api_key from vault.decrypted_secrets where name='anon_key';
  select decrypted_secret into secret from vault.decrypted_secrets where name='cron_secret';
  if project_url is null or project_url !~ '^https://[a-z0-9]+\.supabase\.co$'
    or nullif(api_key,'') is null or nullif(secret,'') is null then
    raise warning 'Blurhash producer is not configured';
    return new;
  end if;
  perform net.http_post(
    url := project_url || '/functions/v1/generate-photo-blurhash',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || api_key,
      'Content-Type', 'application/json',
      'x-blurhash-time', issued,
      'x-blurhash-signature', encode(extensions.hmac('blurhash:' || issued || ':' || new.id::text,secret,'sha256'),'hex')
    ),
    body := jsonb_build_object('record',jsonb_build_object('id',new.id))
  );
  return new;
exception when others then
  raise warning 'Blurhash enqueue failed (%)',sqlstate;
  return new;
end;
$$;

revoke execute on function public.trigger_photo_blurhash() from public,anon,authenticated;
