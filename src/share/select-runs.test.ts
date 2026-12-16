import { describe, expect, test } from "vitest";
import type { RunRecord } from "../core/run-record.js";
import { formatUploadSummary, selectRunsToUpload } from "./select-runs.js";

const SHA = "a".repeat(40);
const SHA256 = "b".repeat(64);

function makeCandidate(
	id: string,
	name: string,
	startedAt: string,
	commit = SHA,
) {
	const record: RunRecord = {
		version: 1,
		name,
		commit,
		command: { argv: ["echo", name], cwd: "." },
		outcome: "passed",
		exitCode: 0,
		startedAt,
		durationMs: 1000,
	};
	return { id, record };
}

describe("selectRunsToUpload", () => {
	test("picks the newest local run per name by startedAt", () => {
		const older = makeCandidate("11111", "migrate", "2026-12-16T09:00:00.000Z");
		const newer = makeCandidate("22222", "migrate", "2026-12-16T10:00:00.000Z");
		const other = makeCandidate("33333", "bench", "2026-12-16T08:00:00.000Z");

		const { selected, skippedSha256 } = selectRunsToUpload(
			[older, newer, other],
			[],
		);
		expect(skippedSha256).toEqual([]);
		expect(selected.map((r) => ({ name: r.record.name, id: r.id }))).toEqual([
			{ name: "bench", id: "33333" },
			{ name: "migrate", id: "22222" },
		]);
	});

	test("skips a name when its newest localId is already present, without uploading older local runs", () => {
		const older = makeCandidate("11111", "migrate", "2026-12-16T09:00:00.000Z");
		const newer = makeCandidate("22222", "migrate", "2026-12-16T10:00:00.000Z");

		const { selected } = selectRunsToUpload(
			[older, newer],
			[{ name: "migrate", localId: "22222" }],
		);
		expect(selected).toEqual([]);
	});

	test("uploads the newest local run when present has a different localId", () => {
		const older = makeCandidate("11111", "migrate", "2026-12-16T09:00:00.000Z");
		const newer = makeCandidate("22222", "migrate", "2026-12-16T10:00:00.000Z");

		const { selected } = selectRunsToUpload(
			[older, newer],
			[{ name: "migrate", localId: "11111" }],
		);
		expect(selected.map((r) => r.id)).toEqual(["22222"]);
	});

	test("separates 64-character SHA-256 records as skipped", () => {
		const sha256Run = makeCandidate(
			"44444",
			"migrate",
			"2026-12-16T10:00:00.000Z",
			SHA256,
		);
		const { selected, skippedSha256 } = selectRunsToUpload([sha256Run], []);
		expect(selected).toEqual([]);
		expect(skippedSha256.map((r) => r.id)).toEqual(["44444"]);
	});
});

describe("formatUploadSummary", () => {
	test("formats combinations cleanly", () => {
		expect(
			formatUploadSummary({
				checks: 4,
				screens: true,
				runs: 1,
				short: "3f9c2ab",
			}),
		).toBe(
			"uploading 4 Check logs, 1 screens comparison and 1 run for 3f9c2ab",
		);
		expect(
			formatUploadSummary({
				checks: 0,
				screens: false,
				runs: 2,
				short: "3f9c2ab",
			}),
		).toBe("uploading 2 runs for 3f9c2ab");
		expect(
			formatUploadSummary({
				checks: 1,
				screens: false,
				runs: 1,
				short: "3f9c2ab",
			}),
		).toBe("uploading 1 Check log and 1 run for 3f9c2ab");
	});
});
