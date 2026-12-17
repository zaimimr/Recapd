const invitePattern =
	/(?:\/join\/|[?&](?:join_?)?code=|"(?:join_?code(?:_input)?|code)"\s*:\s*")[a-z0-9]{6}\b/i;

export function containsInvite(value: unknown): boolean {
	try {
		return invitePattern.test(JSON.stringify(value));
	} catch {
		return true;
	}
}
