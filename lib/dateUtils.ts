import { addDays, max } from "date-fns";

export function safeDate(value: string | number | Date | undefined | null): Date {
	if (!value) return new Date();
	const date = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(date.getTime()) || date.getTime() < 0 || date.getTime() > 8640000000000000) {
		return new Date();
	}
	return date;
}

export const EVENT_RETENTION_DAYS = 14;

export function computeEventExpiry(
	endsAt: string | number | Date,
	createdAt?: string | number | Date | null
): Date {
	const anchor = max([safeDate(endsAt), safeDate(createdAt)]);
	return addDays(anchor, EVENT_RETENTION_DAYS);
}

export function editedEventExpiry(
	end: Date,
	event: { ends_at: string; expires_at: string; event_pass_at?: string | null } | null
): Date {
	if (!event) return computeEventExpiry(end);
	const current = safeDate(event.expires_at);
	if (current.getTime() <= Date.now() || end.getTime() === Date.parse(event.ends_at))
		return current;
	const days = event.event_pass_at ? 60 : EVENT_RETENTION_DAYS;
	return new Date(Math.max(current.getTime(), end.getTime() + days * 86400000));
}
