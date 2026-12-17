revoke update on public.media_items from public, anon, authenticated;
grant update (visibility,deleted_at,thumbnail_path) on public.media_items to authenticated;

create function public.guard_media_paths()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user not in ('anon','authenticated') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.storage_path !~ '^[a-f0-9-]+/[a-f0-9-]+/[^/%\\]+$'
      or split_part(new.storage_path,'/',3) in ('.','..')
      or new.hls_path is not null then
      raise check_violation using message = 'Invalid media path';
    end if;
    new.blurhash := null;
  elsif new.thumbnail_path is not distinct from old.thumbnail_path then
    return new;
  elsif old.thumbnail_path is not null or old.uploaded_by_user_id is distinct from public.current_user_profile_id() then
    raise insufficient_privilege using message = 'Cannot replace a media thumbnail';
  end if;
  if new.thumbnail_path is not null and (
    new.thumbnail_path <> regexp_replace(new.storage_path,'\.[^./]+$','') || '_thumb.jpg'
    or new.thumbnail_path not like new.event_id::text || '/' || new.uploaded_by_user_id::text || '/%'
  ) then
    raise check_violation using message = 'Invalid thumbnail path';
  end if;
  return new;
end;
$$;

create trigger guard_media_paths before insert or update on public.media_items
for each row execute function public.guard_media_paths();
