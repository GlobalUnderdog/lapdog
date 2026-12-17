import { expect, test, vi } from "vitest";
import type { RunPorts } from "../core/ports.js";
import { defaultName, outcome, resultPost } from "./outcome.js";
import { run } from "./run.js";
import { latestRecord, type RunRecord } from "./store.js";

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
	outcome: "passed",
	exitCode: 0,
	startedAt: new Date(0).toISOString(),
	durationMs: 1,
};

test("rejects unsupported record versions before replay", async () => {
	const store = {
		latestRun: vi.fn().mockResolvedValue({
			id: "abc",
			record: { ...record, version: 2 } as unknown as RunRecord,
		}),
		listRuns: vi.fn().mockResolvedValue([]),
		readRunLog: vi.fn().mockResolvedValue(undefined),
		writeRun: vi.fn(),
		listChecks: vi.fn().mockResolvedValue({ checks: [], notRun: [] }),
		readCheckLog: vi.fn().mockResolvedValue(undefined),
		writeChecks: vi.fn(),
		readScreens: vi.fn().mockResolvedValue(undefined),
		writeScreens: vi.fn(),
		readCommit: vi.fn(),
	};
	await expect(
		latestRecord(store, record.commit, record.name),
	).rejects.toThrow();
});

function fixture(previous?: RunRecord) {
	return {
		now: vi
			.fn()
			.mockReturnValueOnce(new Date(0))
			.mockReturnValue(new Date(2000)),
		root: "/repo",
		cwd: "/repo",
		signal: new AbortController().signal,
		status: vi.fn().mockResolvedValue(""),
		statuses: vi.fn().mockResolvedValue(new Map()),
		execute: vi.fn().mockResolvedValue({ exitCode: 0, files: [] }),
		store: {
			writeRun: vi.fn().mockResolvedValue({ id: "new" }),
			listRuns: vi.fn().mockResolvedValue([]),
			readRunLog: vi.fn().mockResolvedValue(undefined),
			latestRun: vi
				.fn()
				.mockResolvedValue(previous && { id: "abc", record: previous }),
			listChecks: vi.fn().mockResolvedValue({ checks: [], notRun: [] }),
			readCheckLog: vi.fn().mockResolvedValue(undefined),
			writeChecks: vi.fn().mockResolvedValue({}),
			readScreens: vi.fn().mockResolvedValue(undefined),
			writeScreens: vi.fn().mockResolvedValue({}),
			readCommit: vi
				.fn()
				.mockResolvedValue({ checks: [], notRun: [], runs: [] }),
		},
		postStatus: vi.fn().mockResolvedValue(undefined),
		repo: vi.fn().mockResolvedValue("sam/parser"),
		commit: vi.fn().mockResolvedValue(record.commit),
		log: vi.fn(),
		temporary: vi.fn(),
		add: vi.fn(),
		remove: vi.fn(),
	} satisfies RunPorts;
}

test("uses the injected clock, command, store and status ports", async () => {
	const ports = fixture();
	const result = await run(ports, record.name, record.command.argv, {
		status: true,
	});
	expect(result).toEqual({ ...record, durationMs: 2000 });
	expect(ports.store.writeRun).toHaveBeenCalledWith({
		record: result,
		files: [],
		noUpload: undefined,
	});
	expect(ports.postStatus.mock.calls).toEqual([
		[
			{
				context: "lapdog/run/hello",
				state: "pending",
				description: "running…",
			},
			record.commit,
		],
		[resultPost(result), record.commit],
	]);
});

test.each([
	{ previous: false, argv: [], force: false, action: "missing" },
	{ previous: false, argv: [], force: true, action: "missing" },
	{ previous: false, argv: ["true"], force: false, action: "run" },
	{ previous: false, argv: ["true"], force: true, action: "run" },
	{ previous: true, argv: [], force: false, action: "reuse" },
	{ previous: true, argv: ["true"], force: false, action: "reuse" },
	{
		previous: true,
		argv: ["true"],
		force: false,
		cwd: "/repo/sub",
		action: "run",
	},
	{ previous: true, argv: ["false"], force: false, action: "run" },
	{ previous: true, argv: [], force: true, action: "compare" },
	{ previous: true, argv: ["false"], force: true, action: "compare" },
])(
	"$action (previous=$previous, argv=$argv, force=$force, cwd=$cwd)",
	async ({ previous, argv, force, cwd, action }) => {
		const failed = {
			...record,
			outcome: "failed",
			exitCode: 17,
		} satisfies RunRecord;
		const ports = fixture(previous ? failed : undefined);
		if (cwd) ports.cwd = cwd;
		const result = run(ports, record.name, argv, { force });
		if (action === "missing") {
			await expect(result).rejects.toThrow(
				'no run "hello" at aaaaaaa; pass the command after --',
			);
		} else if (action === "reuse") {
			await expect(result).resolves.toEqual(failed);
			expect(ports.log).toHaveBeenCalledWith(
				expect.stringContaining("reused abc"),
			);
		} else {
			await expect(result).resolves.toMatchObject({ outcome: "passed" });
			expect(ports.execute).toHaveBeenCalledWith(
				argv.length > 0 ? argv : ["true"],
				ports.cwd,
				"/repo",
				undefined,
			);
		}
		expect(ports.store.writeRun).toHaveBeenCalledTimes(
			action === "run" || action === "compare" ? 1 : 0,
		);
		expect(
			ports.log.mock.calls
				.flat()
				.some((message) => message.startsWith("differs from abc")),
		).toBe(action === "compare");
		expect(ports.postStatus).not.toHaveBeenCalled();
	},
);

test.each(["missing", "matching", "different"])(
	"reused --status handles a %s GitHub status",
	async (state) => {
		const ports = fixture(record);
		const post = resultPost(record);
		if (state !== "missing")
			ports.statuses.mockResolvedValue(
				new Map([
					[
						post.context,
						{
							...post,
							description:
								state === "matching" ? post.description : "passed in 9s",
						},
					],
				]),
			);
		await expect(
			run(ports, record.name, [], { status: true }),
		).resolves.toEqual(record);
		expect(ports.execute).not.toHaveBeenCalled();
		expect(ports.postStatus.mock.calls).toEqual(
			state === "matching" ? [] : [[post, record.commit]],
		);
	},
);
