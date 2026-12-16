import { describe, expect, it } from "vitest";
import type { Check } from "../lib/check-config.js";
import { ActEventTracker } from "./act-events.js";

const check = (name: string, depends_on: string[] = []): Check => ({
	name,
	timeout: 1800,
	depends_on,
});

describe("ActEventTracker", () => {
	it("emits pending on first line, collects per-job logs, and finishes on jobResult", () => {
		const lint = check("ci.yml/lint");
		const test = check("ci.yml/test", ["ci.yml/lint"]);
		const tracker = new ActEventTracker(
			[lint, test],
			new Map([
				["ci.yml/lint", "lint"],
				["ci.yml/test", "test"],
			]),
			new Map([
				["ci.yml/lint", 1],
				["ci.yml/test", 1],
			]),
		);

		expect(
			tracker.ingestLine(
				JSON.stringify({ jobID: "lint", msg: "running lint" }),
				1_000,
			),
		).toEqual([{ type: "pending", check: lint }]);

		expect(
			tracker.ingestLine(
				JSON.stringify({ jobID: "lint", msg: "lint ok" }),
				2_000,
			),
		).toEqual([]);

		const lintDone = tracker.ingestLine(
			JSON.stringify({
				jobID: "lint",
				jobResult: "success",
				msg: "Job succeeded",
			}),
			4_000,
		);
		expect(lintDone).toEqual([
			{
				type: "finished",
				result: {
					check: lint,
					status: "passed",
					duration: 3,
					code: 0,
					timedOut: false,
					log: "running lint\nlint ok\nJob succeeded\n",
				},
			},
		]);

		tracker.ingestLine(
			JSON.stringify({ jobID: "test", msg: "running test" }),
			5_000,
		);
		tracker.ingestLine(
			JSON.stringify({
				jobID: "test",
				jobResult: "failure",
				msg: "Job failed",
			}),
			10_000,
		);

		const final = tracker.finalize(12_000);
		expect(final).toEqual([
			{
				check: lint,
				status: "passed",
				duration: 3,
				code: 0,
				timedOut: false,
				log: "running lint\nlint ok\nJob succeeded\n",
			},
			{
				check: test,
				status: "failed",
				duration: 5,
				code: 1,
				timedOut: false,
				log: "running test\nJob failed\n",
			},
		]);
	});

	it("waits for all matrix legs, prefixes log lines, and fails if any leg fails", () => {
		const test = check("ci.yml/test");
		const tracker = new ActEventTracker(
			[test],
			new Map([["ci.yml/test", "test"]]),
			new Map([["ci.yml/test", 2]]),
		);

		const e1 = tracker.ingestLine(
			JSON.stringify({
				jobID: "test",
				matrix: { node: "20" },
				msg: "node 20 start",
			}),
			1_000,
		);
		expect(e1).toEqual([{ type: "pending", check: test }]);

		const e2 = tracker.ingestLine(
			JSON.stringify({
				jobID: "test",
				matrix: { node: "20" },
				jobResult: "success",
				msg: "node 20 ok",
			}),
			3_000,
		);
		expect(e2).toEqual([]);

		const e3 = tracker.ingestLine(
			JSON.stringify({
				jobID: "test",
				matrix: { node: "22" },
				jobResult: "failure",
				msg: "node 22 fail",
			}),
			6_000,
		);
		expect(e3).toEqual([
			{
				type: "finished",
				result: {
					check: test,
					status: "failed",
					duration: 5,
					code: 1,
					timedOut: false,
					log: [
						"[node=20] node 20 start",
						"[node=20] node 20 ok",
						"[node=22] node 22 fail",
						"",
					].join("\n"),
				},
			},
		]);
	});

	it("marks downstream jobs as blocked when a dependency failed, and unexplained missing jobs as error", () => {
		const lint = check("ci.yml/lint");
		const test = check("ci.yml/test", ["ci.yml/lint"]);
		const build = check("ci.yml/build", ["ci.yml/test"]);
		const other = check("ci.yml/other");
		const tracker = new ActEventTracker(
			[lint, test, build, other],
			new Map([
				["ci.yml/lint", "lint"],
				["ci.yml/test", "test"],
				["ci.yml/build", "build"],
				["ci.yml/other", "other"],
			]),
			new Map(),
		);

		tracker.ingestLine(
			JSON.stringify({ jobID: "lint", jobResult: "failure", msg: "boom" }),
			2_000,
		);
		tracker.ingestLine("non-json fatal error from act", 2_500);

		const final = tracker.finalize(3_000);
		expect(final[0].status).toBe("failed");
		expect(final[1]).toEqual({
			check: test,
			status: "blocked",
			duration: 0,
			blockedOn: ["ci.yml/lint"],
		});
		expect(final[2]).toEqual({
			check: build,
			status: "blocked",
			duration: 0,
			blockedOn: ["ci.yml/test"],
		});
		expect(final[3]).toEqual({
			check: other,
			status: "error",
			duration: 1,
			errorReason: "act exited without a result",
			log: "non-json fatal error from act\n",
		});
	});

	it("marks unfinished jobs as timed-out error when backstop timeout fires", () => {
		const test = check("ci.yml/test");
		const tracker = new ActEventTracker(
			[test],
			new Map([["ci.yml/test", "test"]]),
			new Map(),
		);
		tracker.ingestLine(
			JSON.stringify({ jobID: "test", msg: "still running" }),
			1_000,
		);
		const final = tracker.finalize(61_000, { timedOut: true });
		expect(final).toEqual([
			{
				check: test,
				status: "error",
				duration: 60,
				timedOut: true,
				errorReason: "timeout",
				log: "still running\n",
			},
		]);
	});
});
