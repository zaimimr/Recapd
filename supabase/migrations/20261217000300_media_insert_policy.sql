create function public.can_publish_media(
  p_event_id uuid, p_path text, p_type text, p_duration_ms integer
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from storage.objects o
    join public.events e on e.id = p_event_id
    where e.expires_at > now()
      and public.is_event_participant(e.id)
      and p_path like e.id::text || '/' || public.current_user_profile_id()::text || '/%'
      and o.bucket_id = 'event-photos' and o.name = p_path
      and (o.metadata->>'size')::bigint between 1 and public.media_size_limit_bytes(e.id,public.current_user_profile_id())
      and (p_type = 'photo' or (
        p_type = 'video' and p_duration_ms between 1 and public.media_duration_limit_ms(e.id,public.current_user_profile_id())
      ))
  );
$$;

revoke all on function public.can_publish_media(uuid,text,text,integer) from public,anon;
grant execute on function public.can_publish_media(uuid,text,text,integer) to authenticated;

drop policy if exists "Participants can insert their own event media" on public.media_items;
create policy "Participants can insert their own event media"
on public.media_items for insert to authenticated
with check (
  uploaded_by_user_id = public.current_user_profile_id()
  and public.can_publish_media(event_id,storage_path,media_type,duration_milliseconds)
  and (thumbnail_path is null or thumbnail_path like event_id::text || '/' || uploaded_by_user_id::text || '/%')
);

drop function if exists public.can_insert_media_item_for_event(uuid,uuid,text,integer);
drop function if exists public.get_effective_video_duration_limit(uuid,uuid);
drop function if exists public.get_event_host_plan_id(uuid);
drop function if exists public.media_object_size_bytes(text);
revoke execute on function public.media_size_limit_bytes(uuid,uuid) from public,anon,authenticated;
revoke execute on function public.media_duration_limit_ms(uuid,uuid) from public,anon,authenticated;
