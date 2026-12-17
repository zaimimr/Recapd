create or replace function public.stamp_media_object_size()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
	v_size bigint;
begin
	select (o.metadata ->> 'size')::bigint into v_size
	from storage.objects o
	where o.bucket_id = 'event-photos' and o.name = new.storage_path;

	if v_size is not null then
		new.file_size_bytes := v_size;
	end if;
	return new;
end;
$$;

revoke execute on function public.stamp_media_object_size() from public, anon, authenticated;

drop trigger if exists stamp_media_object_size on public.media_items;
create trigger stamp_media_object_size
	before insert on public.media_items
	for each row execute function public.stamp_media_object_size();

update public.media_items m
set file_size_bytes = (o.metadata ->> 'size')::bigint
from storage.objects o
where o.bucket_id = 'event-photos'
	and o.name = m.storage_path
	and o.metadata ->> 'size' is not null
	and m.file_size_bytes is distinct from (o.metadata ->> 'size')::bigint;
