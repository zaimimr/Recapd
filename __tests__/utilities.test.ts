jest.mock("@/lib/storage", () => ({ uploadMedia: jest.fn() }));

import { addDays } from "date-fns";
import { getAvatarColor } from "@/lib/colors";
import {
	computeEventExpiry,
	EVENT_RETENTION_DAYS,
	editedEventExpiry,
	safeDate,
} from "@/lib/dateUtils";
import { FREE_MAX_VIDEO_DURATION_MS, PRO_MAX_VIDEO_DURATION_MS } from "@/lib/mediaLibrary";
import { generateUploadId } from "@/lib/uploadId";
import { formatDuration } from "@/lib/utils";

jest.mock("expo-image-picker", () => ({}));
jest.mock("expo-media-library", () => ({}));

describe("safeDate", () => {
	const before = Date.now();

	function isRecentDate(date: Date) {
		const t = date.getTime();
		return t >= before && t <= Date.now();
	}

	it("returns current date for null", () => {
		expect(isRecentDate(safeDate(null))).toBe(true);
	});

	it("returns current date for undefined", () => {
		expect(isRecentDate(safeDate(undefined))).toBe(true);
	});

	it("returns current date for empty string", () => {
		expect(isRecentDate(safeDate(""))).toBe(true);
	});

	it("returns current date for 0 (falsy)", () => {
		expect(isRecentDate(safeDate(0))).toBe(true);
	});

	it("returns the same Date object when given a valid Date", () => {
		const d = new Date("2024-06-15T12:00:00Z");
		expect(safeDate(d)).toBe(d);
	});

	it("parses a valid ISO string", () => {
		const result = safeDate("2024-01-01T00:00:00Z");
		expect(result.getTime()).toBe(new Date("2024-01-01T00:00:00Z").getTime());
	});

	it("parses a valid timestamp number", () => {
		const ts = 1700000000000;
		expect(safeDate(ts).getTime()).toBe(ts);
	});

	it("returns current date for NaN-producing string", () => {
		expect(isRecentDate(safeDate("not-a-date"))).toBe(true);
	});

	it("returns current date for negative timestamp", () => {
		expect(isRecentDate(safeDate(-1))).toBe(true);
	});

	it("returns current date for timestamp exceeding max", () => {
		expect(isRecentDate(safeDate(8640000000000001))).toBe(true);
	});

	it("accepts timestamp at the max boundary", () => {
		expect(safeDate(8640000000000000).getTime()).toBe(8640000000000000);
	});
});

describe("computeEventExpiry", () => {
	const retentionMs = EVENT_RETENTION_DAYS * 24 * 60 * 60 * 1000;

	function isRecentExpiry(date: Date, before: number) {
		const t = date.getTime();
		return (
			t >= addDays(before, EVENT_RETENTION_DAYS).getTime() &&
			t <= addDays(Date.now(), EVENT_RETENTION_DAYS).getTime()
		);
	}

	it("adds EVENT_RETENTION_DAYS to endsAt when it is later than createdAt", () => {
		const endsAt = new Date("2024-06-15T12:00:00Z");
		const createdAt = new Date("2024-06-01T00:00:00Z");
		expect(computeEventExpiry(endsAt, createdAt).getTime()).toBe(endsAt.getTime() + retentionMs);
	});

	it("adds EVENT_RETENTION_DAYS to createdAt when it is later than endsAt", () => {
		const endsAt = new Date("2024-06-01T00:00:00Z");
		const createdAt = new Date("2024-06-15T12:00:00Z");
		expect(computeEventExpiry(endsAt, createdAt).getTime()).toBe(createdAt.getTime() + retentionMs);
	});

	it("anchors on the current time when createdAt is omitted and endsAt is in the past", () => {
		const before = Date.now();
		const endsAt = new Date("2020-01-01T00:00:00Z");
		expect(isRecentExpiry(computeEventExpiry(endsAt), before)).toBe(true);
	});

	it("anchors on endsAt when createdAt is omitted and endsAt is in the future", () => {
		const endsAt = new Date(Date.now() + retentionMs);
		expect(computeEventExpiry(endsAt).getTime()).toBe(endsAt.getTime() + retentionMs);
	});
});

describe("formatDuration", () => {
	it("formats 0ms as 00:00:00", () => {
		expect(formatDuration(0)).toBe("00:00:00");
	});

	it("formats 5000ms as 00:00:05", () => {
		expect(formatDuration(5000)).toBe("00:00:05");
	});

	it("formats 500ms as 00:00:01 (rounds up)", () => {
		expect(formatDuration(500)).toBe("00:00:01");
	});

	it("formats 65000ms as 00:01:05", () => {
		expect(formatDuration(65000)).toBe("00:01:05");
	});

	it("formats 125000ms as 00:02:05", () => {
		expect(formatDuration(125000)).toBe("00:02:05");
	});

	it("formats 3661000ms with hours as 01:01:01", () => {
		expect(formatDuration(3661000)).toBe("01:01:01");
	});

	it("returns 00:00:00 for negative values", () => {
		expect(formatDuration(-1000)).toBe("00:00:00");
	});

	it("returns 00:00:00 for NaN", () => {
		expect(formatDuration(NaN)).toBe("00:00:00");
	});

	it("returns 00:00:00 for Infinity", () => {
		expect(formatDuration(Infinity)).toBe("00:00:00");
	});

	it("returns 00:00:00 for -Infinity", () => {
		expect(formatDuration(-Infinity)).toBe("00:00:00");
	});
});

describe("getAvatarColor", () => {
	it("returns a valid hex color", () => {
		expect(getAvatarColor("Alice")).toMatch(/^#[0-9a-fA-F]{6}$/);
	});

	it("is deterministic for the same name", () => {
		expect(getAvatarColor("Bob")).toBe(getAvatarColor("Bob"));
	});

	it("returns a color for empty string", () => {
		expect(getAvatarColor("")).toMatch(/^#[0-9a-fA-F]{6}$/);
	});

	it("empty string hashes to index 0", () => {
		expect(getAvatarColor("")).toBe("#FF2D8E");
	});

	it("produces different colors for different names", () => {
		const colors = new Set(["Alice", "Bob", "Charlie", "Dave"].map(getAvatarColor));
		expect(colors.size).toBeGreaterThan(1);
	});
});

describe("generateUploadId", () => {
	it("starts with upload_ prefix", () => {
		expect(generateUploadId()).toMatch(/^upload_/);
	});

	it("matches expected format: upload_{timestamp}_{random}", () => {
		expect(generateUploadId()).toMatch(/^upload_\d+_[a-z0-9]+$/);
	});

	it("produces unique IDs on consecutive calls", () => {
		const ids = new Set(Array.from({ length: 20 }, () => generateUploadId()));
		expect(ids.size).toBe(20);
	});
});

describe("video duration constants", () => {
	it("PRO_MAX_VIDEO_DURATION_MS is 300 seconds", () => {
		expect(PRO_MAX_VIDEO_DURATION_MS).toBe(300000);
	});

	it("FREE_MAX_VIDEO_DURATION_MS is 30 seconds", () => {
		expect(FREE_MAX_VIDEO_DURATION_MS).toBe(30000);
	});
});

describe("editedEventExpiry", () => {
	const event = {
		ends_at: "2099-01-10T00:00:00Z",
		expires_at: "2099-03-11T00:00:00Z",
		event_pass_at: "2099-01-01T00:00:00Z",
	};
	test("keeps a paid deadline on title edits and earlier end dates", () => {
		for (const end of [event.ends_at, "2099-01-08T00:00:00Z"]) {
			expect(editedEventExpiry(new Date(end), event).getTime()).toBe(Date.parse(event.expires_at));
		}
	});
	test("keeps delayed deadlines and extends paid deadlines", () => {
		const end = new Date("2099-01-12T00:00:00Z");
		expect(editedEventExpiry(end, { ...event, event_pass_at: null }).getTime()).toBe(
			Date.parse(event.expires_at)
		);
		expect(editedEventExpiry(end, event).getTime()).toBe(Date.parse("2099-03-13T00:00:00Z"));
	});
});

describe("dates read in English whatever the phone language", () => {
	const RealDateTimeFormat = Intl.DateTimeFormat;

	afterEach(() => {
		Intl.DateTimeFormat = RealDateTimeFormat;
	});

	function pretendPhoneLocale(locale: string) {
		Intl.DateTimeFormat = ((requested?: string, options?: Intl.DateTimeFormatOptions) =>
			new RealDateTimeFormat(
				requested ?? locale,
				options
			)) as unknown as typeof Intl.DateTimeFormat;
	}

	test("month names stay English on a Norwegian phone", () => {
		pretendPhoneLocale("nb-NO");
		const { formatLocalizedDate } = require("@/lib/utils");
		expect(
			formatLocalizedDate("2026-12-17T12:00:00Z", {
				month: "long",
				day: "numeric",
				timeZone: "UTC",
			})
		).toBe("December 17");
	});

	test("the clock follows the phone, 24 hour in Norway and 12 hour in the US", () => {
		const { formatLocalizedTime } = require("@/lib/utils");
		pretendPhoneLocale("nb-NO");
		expect(formatLocalizedTime("2026-12-17T15:05:00Z", { timeZone: "UTC" })).toBe("15:05");
		pretendPhoneLocale("en-US");
		expect(formatLocalizedTime("2026-12-17T15:05:00Z", { timeZone: "UTC" })).toMatch(/^3:05\sPM$/);
	});
});
