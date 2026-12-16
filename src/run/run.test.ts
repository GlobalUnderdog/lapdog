import { expect, test, vi } from "vitest";
import { defaultName, outcome } from "./outcome.js";
import { run } from "./run.js";
import { load, type RunRecord } from "./store.js";

test("builds valid names up to the first flag", () => {
	expect(defaultName(["pnpm", "db:migrate", "--dry-run"])).toBe(
		"pnpm-db-migrate",
	);
	expect(defaultName(["./scripts/build"])).toBe("scripts-build");
	expect(defaultName(["!!!"])).toBe("run");
});
test("distinguishes timeout from a command returning 124", () => {
	expect(outcome(0)).toBe("passed");
	expect(outcome(124)).toBe("failed");
	expect(outcome(null)).toBe("timed-out");
});
const record: RunRecord = {
	version: 1,
	name: "hello",
	command: { argv: ["true"], cwd: "." },
	commit: "a".repeat(40),
	cleanTree: true,
	outcome: "passed",
	exitCode: 0,
	startedAt: new Date(0).toISOString(),
	durationMs: 1,
};

test("rejects unsupported record versions before replay", () => {
	const store = {
		read: () => ({ id: "abc", record: { ...record, version: 2 } }),
		write: vi.fn(),
	};
	expect(() => load(store, "abc")).toThrow();
});

test("uses the injected clock, command, store and status ports", async () => {
	const postStatus = vi.fn().mockResolvedValue(undefined);
	const write = vi.fn().mockReturnValue("abc");
	const log = vi.fn();
	const { name, command, commit } = record;
	const result = await run(
		{
			now: vi
				.fn()
				.mockReturnValueOnce(new Date(0))
				.mockReturnValueOnce(new Date(2000)),
			signal: new AbortController().signal,
			status: () => Promise.resolve(""),
			execute: () => Promise.resolve({ exitCode: 0, files: [] }),
			store: { write, read: vi.fn() },
			postStatus,
			repo: () => Promise.resolve("sam/parser"),
			log,
		},
		"/repo",
		{ name, command, commit },
		{ status: true },
	);
	expect(result).toEqual({ ...record, durationMs: 2000 });
	expect(write).toHaveBeenCalledWith(result, []);
	expect(log).toHaveBeenCalledWith(
		`posted 1 Commit Status to sam/parser ${commit.slice(0, 7)}`,
	);
	expect(postStatus.mock.calls).toEqual([
		[
			{
				context: "lapdog/run/hello",
				state: "pending",
				description: "running…",
			},
			commit,
		],
		[
			{
				context: "lapdog/run/hello",
				state: "success",
				description: "passed in 2s",
			},
			commit,
		],
	]);
});
