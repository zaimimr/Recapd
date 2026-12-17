do $$
declare
  host uuid := gen_random_uuid();
  subject uuid := gen_random_uuid();
  album uuid := gen_random_uuid();
  stored text;
  missing text;
begin
  insert into auth.users(id) values(subject);
  insert into public.users(id,auth_user_id,display_name) values(host,subject,'Host');
  insert into public.events(id,created_by_user_id,title,join_code,starts_at,ends_at,expires_at)
    values(album,host,'Album','SIZE01',now(),now()+interval '1 day',now()+interval '15 days');
  stored := album::text || '/' || host::text || '/a.jpg';
  missing := album::text || '/' || host::text || '/b.jpg';
  insert into storage.objects(bucket_id,name,metadata) values('event-photos',stored,'{"size":"4321"}');
  insert into public.media_items(event_id,uploaded_by_user_id,captured_at,media_type,storage_path,file_size_bytes)
    values(album,host,now(),'photo',stored,1),(album,host,now(),'photo',missing,77);
  assert (select file_size_bytes = 4321 from public.media_items where storage_path = stored);
  assert (select file_size_bytes = 77 from public.media_items where storage_path = missing);
end;
$$;
