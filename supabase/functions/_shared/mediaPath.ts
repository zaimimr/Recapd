export function validMediaPaths(item: {
	event_id: string;
	storage_path: string;
	thumbnail_path: string | null;
}): boolean {
	const valid = (path: string) => {
		const parts = path.split("/");
		return (
			parts.length === 3 &&
			parts[0] === item.event_id &&
			parts.every((part) => part && part !== "." && part !== ".." && !/[\\%]/.test(part))
		);
	};
	return valid(item.storage_path) && (item.thumbnail_path === null || valid(item.thumbnail_path));
}
