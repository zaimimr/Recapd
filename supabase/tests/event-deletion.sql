begin;
create role anon;
create role authenticated;
create role service_role;
create schema storage;
create table storage.objects(bucket_id text, name text);
create table public.users(id uuid primary key, auth_user_id uuid, subscription_tier text);
create table public.events(id uuid primary key, created_by_user_id uuid, status text, expires_at timestamptz);
create table public.event_participants(event_id uuid references public.events on delete cascade, user_id uuid, role text);
create table public.media_items(event_id uuid references public.events on delete cascade);
grant all on public.events to authenticated;
\ir ../migrations/20261217000100_claim_event_deletion.sql

do $$
declare
  host uuid := gen_random_uuid();
  guest uuid := gen_random_uuid();
  host_auth uuid := gen_random_uuid();
  guest_auth uuid := gen_random_uuid();
  album uuid := gen_random_uuid();
  result jsonb;
begin
  assert not has_function_privilege('authenticated','public.event_deletion_batch(uuid,uuid)','execute');
  assert not has_table_privilege('authenticated','public.events','delete');
  insert into public.users values (host,host_auth,'free'),(guest,guest_auth,'free');
  insert into public.events(id,created_by_user_id,status,expires_at) values (album,host,'ended',now()-interval '1 day');
  insert into public.event_participants values (album,host,'host'),(album,guest,'guest');
  insert into public.media_items values (album);
  insert into storage.objects select 'event-photos',album||'/member/nested/'||i from generate_series(1,101) i;
  insert into storage.objects values ('thumbnails',album||'/thumb'),('event-photos','other/keep');
  update public.events set expires_at=now()+interval '2 days' where id=album;
  assert public.event_deletion_batch(album,null)->>'state'='skipped';
  assert public.event_deletion_batch(album,guest_auth)->>'state'='denied';
  assert (select deletion_claimed_at is null from public.events where id=album);
  result := public.event_deletion_batch(album,host_auth);
  assert result->>'state'='pending' and jsonb_array_length(result->'paths')=100;
  assert public.event_deletion_batch(album,guest_auth)->>'state'='denied';
  assert public.event_deletion_batch(album,null)=result;
  assert (select count(*) from public.event_participants)=2;
  assert (select count(*) from public.media_items)=1;
  begin
    update public.events set expires_at=now()+interval '2 days' where id=album;
    raise exception 'extended a claimed album';
  exception when check_violation then null;
  end;
  delete from storage.objects where name in (select jsonb_array_elements_text(result->'paths'));
  result := public.event_deletion_batch(album,null);
  assert jsonb_array_length(result->'paths')=1;
  delete from storage.objects where name in (select jsonb_array_elements_text(result->'paths'));
  assert public.event_deletion_batch(album,null)->>'bucket'='thumbnails';
  delete from storage.objects where bucket_id='thumbnails';
  assert public.event_deletion_batch(album,host_auth)->>'state'='deleted';
  assert public.event_deletion_batch(album,host_auth)->>'state'='deleted';
  assert public.event_deletion_batch(album,guest_auth)->>'state'='denied';
  assert not exists(select from public.events);
  assert not exists(select from public.media_items);
  assert not exists(select from public.event_participants);
  assert (select count(*) from storage.objects)=1;
  album := gen_random_uuid();
  insert into public.events(id,created_by_user_id,status,expires_at) values (album,host,'ended',now()-interval '1 day');
  update public.users set subscription_tier='pro' where id=host;
  assert public.event_deletion_batch(album,null)->>'state'='skipped';
  update public.users set subscription_tier='free' where id=host;
  assert public.event_deletion_batch(album,null)->>'state'='deleted';
end;
$$;
rollback;
