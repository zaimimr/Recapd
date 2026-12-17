create function public.enforce_event_retention()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('anon','authenticated') then
    if tg_op = 'INSERT' then
      new.created_at := now();
      new.expires_at := greatest(new.ends_at, new.created_at) + interval '14 days';
      new.deletion_delayed_at := null;
      new.last_host_reminder_at := null;
      new.host_invite_nudge_sent_at := null;
    else
      new.id := old.id;
      new.created_by_user_id := old.created_by_user_id;
      new.created_at := old.created_at;
      new.expires_at := old.expires_at;
      new.deletion_delayed_at := old.deletion_delayed_at;
      new.last_host_reminder_at := old.last_host_reminder_at;
      new.host_invite_nudge_sent_at := old.host_invite_nudge_sent_at;
      if new.ends_at is distinct from old.ends_at and old.expires_at > now() then
        new.expires_at := greatest(old.expires_at, new.ends_at +
          case when old.event_pass_at is null then interval '14 days' else interval '60 days' end);
      end if;
    end if;
    new.status := case
      when new.expires_at <= now() then 'expired'
      when new.ends_at <= now() then 'ended'
      when new.starts_at <= now() then 'live'
      else 'scheduled'
    end;
  elsif tg_op = 'UPDATE' and new.event_pass_at is not null and old.event_pass_at is null then
    new.expires_at := greatest(old.expires_at, new.expires_at, new.ends_at + interval '60 days');
  end if;
  return new;
end;
$$;

create trigger enforce_event_retention
before insert or update on public.events
for each row execute function public.enforce_event_retention();
