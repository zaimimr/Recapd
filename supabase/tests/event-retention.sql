begin;
create role authenticated;
create role service_role;
create table public.events(
  id integer primary key, title text, created_by_user_id uuid,
  created_at timestamptz, ends_at timestamptz, starts_at timestamptz, status text,
  expires_at timestamptz not null, deletion_delayed_at timestamptz,
  last_host_reminder_at timestamptz, host_invite_nudge_sent_at timestamptz, event_pass_at timestamptz
);
grant select, insert, update on public.events to authenticated, service_role;
\ir ../migrations/20261217000200_server_event_retention.sql
set local role authenticated;
insert into public.events(id,ends_at,created_at,expires_at,last_host_reminder_at,deletion_delayed_at)
values (1,now()-interval '1 day',now()+interval '1 year',now()+interval '4 years',now(),now());
do $$
begin
  assert (select expires_at=now()+interval '14 days' and created_at=now() and last_host_reminder_at is null and deletion_delayed_at is null from public.events);
end;
$$;
set local role service_role;
update public.events set event_pass_at=now(),expires_at=now()+interval '70 days',deletion_delayed_at=now(),last_host_reminder_at=now(),host_invite_nudge_sent_at=now();
set local role authenticated;
update public.events set title='Edited',ends_at=ends_at,expires_at=now(),deletion_delayed_at=null,last_host_reminder_at=null,host_invite_nudge_sent_at=null,created_at=now()+interval '1 year';
do $$
begin
  assert (select title='Edited' and expires_at=now()+interval '70 days' and deletion_delayed_at=now() and last_host_reminder_at=now() and host_invite_nudge_sent_at=now() and created_at=now() from public.events);
  update public.events set ends_at=now()+interval '20 days';
  assert (select expires_at=now()+interval '80 days' from public.events);
  update public.events set ends_at=now();
  assert (select expires_at=now()+interval '80 days' from public.events);
  insert into public.events(id,ends_at) values (2,now()+interval '2 days');
  assert (select expires_at=now()+interval '16 days' from public.events where id=2);
end;
$$;
rollback;
