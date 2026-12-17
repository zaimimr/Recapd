update public.subscription_plans
set capabilities = capabilities || jsonb_build_object('maxSingleFileSizeBytes',
  case when id = 'pro' then 5368709120 else 524288000 end)
where id in ('free','pro') and not capabilities ? 'maxSingleFileSizeBytes';

create or replace function public.media_duration_limit_ms(p_event_id uuid, p_uploader uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
	select greatest(
		coalesce((hp.capabilities->>'maxSingleVideoDurationMs')::bigint, 30000),
		coalesce((up.capabilities->>'maxSingleVideoDurationMs')::bigint, 30000)
	)
	from public.events e
	join public.subscription_plans hp on hp.id = public.get_event_host_plan_id(e.id)
	left join public.users uu on uu.id = p_uploader
	left join public.subscription_plans up on up.id = uu.subscription_tier
	where e.id = p_event_id;
$$;

create or replace function public.media_size_limit_bytes(p_event_id uuid, p_uploader uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
	select greatest(
		coalesce((hp.capabilities->>'maxSingleFileSizeBytes')::bigint, 524288000),
		coalesce((up.capabilities->>'maxSingleFileSizeBytes')::bigint, 524288000)
	)
	from public.events e
	join public.subscription_plans hp on hp.id = public.get_event_host_plan_id(e.id)
	left join public.users uu on uu.id = p_uploader
	left join public.subscription_plans up on up.id = uu.subscription_tier
	where e.id = p_event_id;
$$;
