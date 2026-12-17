create function public.filter_invite_telemetry()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.message in ('Fetch event by code error','Event lookup failed') or new.metadata ? 'joinCode' then
    new.metadata := '{}'::jsonb;
    new.stack_trace := null;
  end if;
  return new;
end;
$$;

create trigger filter_invite_telemetry
before insert or update on public.telemetry_events
for each row execute function public.filter_invite_telemetry();
