do $$
declare
  owner uuid := gen_random_uuid();
  subject uuid := gen_random_uuid();
  album uuid := gen_random_uuid();
  prefix text := album || '/' || owner || '/';
  tier text;
  max_size bigint;
  max_ms integer;
begin
  insert into auth.users(id) values(subject);
  insert into public.users(id,auth_user_id,display_name) values(owner,subject,'Host');
  insert into public.events(id,created_by_user_id,title,join_code,starts_at,ends_at,expires_at)
    values(album,owner,'Album','ABCDEF',now(),now()+interval '1 day',now()+interval '15 days');
  insert into public.event_participants(event_id,user_id,role) values(album,owner,'host');
  perform set_config('test.uid',subject::text,true);
  foreach tier in array array['free','pro','pass'] loop
    perform set_config('request.jwt.claims','{"role":"service_role"}',true);
    update public.users set subscription_tier=case when tier='pro' then 'pro' else 'free' end where id=owner;
    if tier='pass' then
      update public.events set event_pass_at=now() where id=album;
    end if;
    max_size := case when tier='free' then 524288000 else 5368709120 end;
    max_ms := case when tier='free' then 30000 else 300000 end;
    insert into storage.objects(bucket_id,name,metadata)
    values ('event-photos',prefix||tier||'.jpg',jsonb_build_object('size',1234)),
           ('event-photos',prefix||tier||'.mp4',jsonb_build_object('size',max_size)),
           ('event-photos',prefix||tier||'-large.jpg',jsonb_build_object('size',max_size+1)),
           ('event-photos',prefix||tier||'-long.mp4',jsonb_build_object('size',1234));
    perform set_config('request.jwt.claims','{"role":"authenticated"}',true);
    set local role authenticated;
    insert into public.media_items(event_id,uploaded_by_user_id,captured_at,media_type,storage_path,duration_milliseconds)
    values (album,owner,now(),'photo',prefix||tier||'.jpg',null),
           (album,owner,now(),'video',prefix||tier||'.mp4',max_ms);
    begin
      insert into public.media_items(event_id,uploaded_by_user_id,captured_at,media_type,storage_path,file_size_bytes)
      values (album,owner,now(),'photo',prefix||tier||'-large.jpg',1);
      raise exception 'oversize photo accepted for %',tier;
    exception when insufficient_privilege then null;
    end;
    begin
      insert into public.media_items(event_id,uploaded_by_user_id,captured_at,media_type,storage_path,duration_milliseconds)
      values (album,owner,now(),'video',prefix||tier||'-long.mp4',max_ms+1);
      raise exception 'long video accepted for %',tier;
    exception when insufficient_privilege then null;
    end;
    begin
      insert into public.media_items(event_id,uploaded_by_user_id,captured_at,media_type,storage_path,file_size_bytes)
      values (album,owner,now(),'photo',prefix||'absent.jpg',1);
      raise exception 'missing object accepted for %',tier;
    exception when insufficient_privilege then null;
    end;
    begin
      insert into public.media_items(event_id,uploaded_by_user_id,captured_at,media_type,storage_path)
      values (album,owner,now(),'video',prefix||tier||'-long.mp4');
      raise exception 'missing duration accepted for %',tier;
    exception when insufficient_privilege then null;
    end;
    begin
      update public.media_items set storage_path='other/path.jpg' where event_id=album;
      raise exception 'mutable storage path';
    exception when insufficient_privilege then null;
    end;
    begin
      update public.media_items set thumbnail_path='other/owner/file.jpg' where storage_path=prefix||tier||'.mp4';
      raise exception 'cross-album thumbnail accepted';
    exception when check_violation then null;
    end;
    update public.media_items set thumbnail_path=prefix||tier||'_thumb.jpg' where storage_path=prefix||tier||'.mp4';
    assert found;
    begin
      update public.media_items set thumbnail_path=null where storage_path=prefix||tier||'.mp4';
      raise exception 'existing thumbnail removed';
    exception when insufficient_privilege then null;
    end;
    update public.media_items set visibility='hidden' where storage_path=prefix||tier||'.jpg';
    assert found;
    reset role;
  end loop;
  assert (select count(*) from net.requests)=6;
  assert not exists (
    select from net.requests
    where body #>> '{record,storage_path}' is not null or body #>> '{record,id}' is null
       or headers->>'x-blurhash-signature' is distinct from
         encode(extensions.hmac('blurhash:' || (headers->>'x-blurhash-time') || ':' || (body #>> '{record,id}'),'test','sha256'),'hex')
  );
  assert (select count(*) from public.media_items where event_id=album)=6;
end;
$$;
