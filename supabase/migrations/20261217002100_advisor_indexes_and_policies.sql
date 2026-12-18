alter policy "Users can insert their own profile row" on public.users
	with check (auth_user_id = (select auth.uid()));

alter policy "Users can update their own profile row" on public.users
	using (auth_user_id = (select auth.uid()))
	with check (auth_user_id = (select auth.uid()));

create index if not exists idx_media_items_uploaded_by_user_id on public.media_items (uploaded_by_user_id);
create index if not exists idx_events_created_by_user_id on public.events (created_by_user_id);
create index if not exists idx_event_pass_redemptions_event_id on public.event_pass_redemptions (event_id);
create index if not exists idx_event_pass_redemptions_user_id on public.event_pass_redemptions (user_id);
create index if not exists idx_event_removed_guests_user_id on public.event_removed_guests (user_id);
create index if not exists idx_event_deletion_receipts_owner_id on public.event_deletion_receipts (owner_id);
create index if not exists idx_telemetry_events_event_id on public.telemetry_events (event_id);
