import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import type { RunRecord } from "../core/records.js";
import { openDatabase } from "./local-db/open.js";
import {
	artifact,
	checkResult,
	checkRun,
	commandRun,
} from "./local-db/schema.js";
import { LocalStore } from "./local-store.js";

function folder() {
	const dir = mkdtempSync(join(tmpdir(), "lapdog-store-"));
	onTestFinished(() => rmSync(dir, { force: true, recursive: true }));
	return dir;
}

const sha1 = "a".repeat(40);
const sha2 = "b".repeat(40);

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
	return {
		version: 1,
		name: "lint",
		commit: sha1,
		command: { argv: ["pnpm", "lint"], cwd: "." },
		outcome: "passed",
		exitCode: 0,
		startedAt: "2026-12-16T12:00:00.000Z",
		durationMs: 1200,
		...overrides,
	};
}

test("reads run records by id or unique prefix", async () => {
	const dir = folder();
	const store = new LocalStore({ gitDir: dir });
	const record = makeRun();
	const { id } = await store.writeRun({ record, files: [] });
	expect(await store.readRunByPrefix(id)).toEqual({ id, record });
	expect(await store.readRunByPrefix(id.slice(0, 3))).toEqual({ id, record });
	const db = await openDatabase(join(dir, "lapdog"));
	const [row] = await db.select().from(commandRun);
	await db
		.insert(commandRun)
		.values({ ...row, id: id.slice(0, 9) + (id.endsWith("0") ? "1" : "0") });
	db.$client.close();
	await expect(store.readRunByPrefix(id.slice(0, 3))).rejects.toThrow(
		/ambiguous/,
	);
	await expect(store.readRunByPrefix("../")).rejects.toThrow(/no record/);
});

test("a failed run write publishes nothing and cleans staging files", async () => {
	const dir = folder();
	const store = new LocalStore({ gitDir: dir });
	const file = {
		name: "file",
		bytes: Buffer.from("data"),
		mediaType: "text/plain",
	};
	await expect(
		store.writeRun({ record: makeRun(), files: [file, file] }),
	).rejects.toThrow();
	expect(readdirSync(join(dir, "lapdog", "attachments", "run"))).toEqual([]);
});

test("finds the newest run Record by commit and name regardless of write order", async () => {
	const store = new LocalStore({ gitDir: folder() });
	const matching = makeRun({ startedAt: "2026-12-16T12:00:00.000Z" });
	const { id } = await store.writeRun({ record: matching, files: [] });
	await store.writeRun({
		record: makeRun({ startedAt: "2026-12-16T10:00:00.000Z" }),
		files: [],
	});
	await store.writeRun({
		record: makeRun({ commit: sha2, startedAt: "2026-12-16T13:00:00.000Z" }),
		files: [],
	});
	await store.writeRun({
		record: makeRun({ name: "test", startedAt: "2026-12-16T13:00:00.000Z" }),
		files: [],
	});
	expect(await store.latestRun(sha1, "lint")).toEqual({ id, record: matching });
	expect(await store.latestRun("c".repeat(40), "lint")).toBeUndefined();
});

test("writes and reads checks, logs, not-run entries, runs, and screens via readCommit", async () => {
	const gitDir = folder();
	const outDir = folder();
	writeFileSync(join(outDir, "btn-diff.png"), "png-bytes");
	const store = new LocalStore({ gitDir });

	const runRes = await store.writeRun({
		record: makeRun({ name: "migrate" }),
		files: [
			{
				name: "output.log",
				bytes: Buffer.from("migrated ok\n"),
				mediaType: "text/plain",
			},
		],
	});

	await store.writeChecks({
		sha: sha1,
		checks: [
			{
				name: "ci.yml/test",
				outcome: { status: "failed", durationMs: 3000, exitCode: 1 },
			},
		],
		logs: [{ name: "ci.yml/test", log: "boom\n" }],
		notRun: {
			workflowFile: "ci.yml",
			entries: [{ job: "deploy", reason: "needs secrets" }],
		},
	});

	await store.writeScreens({
		baseSha: sha2,
		headSha: sha1,
		note: "1 changed",
		storybookConfig: ".storybook",
		outDir,
		results: [
			{
				id: "btn",
				title: "Button",
				name: "Primary",
				status: "changed",
				images: [
					{
						variant: "diff",
						file: "btn-diff.png",
						githubUrl: "https://github.com/user-attachments/assets/abc",
					},
				],
			},
		],
	});

	const commit = await store.readCommit(sha1);
	expect(commit.checks).toEqual([
		{
			createdAt: expect.stringMatching(/^\d{4}-.*Z$/),
			name: "ci.yml/test",
			outcome: { status: "failed", durationMs: 3000, exitCode: 1 },
		},
	]);
	expect(commit.notRun).toEqual([{ job: "deploy", reason: "needs secrets" }]);
	expect(commit.runs).toHaveLength(1);
	expect(commit.runs[0]).toMatchObject({
		id: runRes.id,
		name: "migrate",
		hasLog: true,
	});
	expect(commit.screens).toMatchObject({
		baseSha: sha2,
		headSha: sha1,
		note: "1 changed",
		storybookConfig: ".storybook",
	});
	expect(commit.screens?.results[0].images).toEqual([
		{
			variant: "diff",
			file: "btn-diff.png",
			githubUrl: "https://github.com/user-attachments/assets/abc",
		},
	]);
	const out = commit.screens?.outDir;
	if (!out) throw new Error("missing screen directory");
	expect(readFileSync(join(out, "btn-diff.png"), "utf8")).toBe("png-bytes");
	expect(
		(await store.readLog({ kind: "check", commit: sha1, name: "ci.yml/test" }))
			?.content,
	).toBe("boom\n");
	expect(
		(await store.readLog({ kind: "run", commit: sha1, id: runRes.id }))
			?.content,
	).toBe("migrated ok\n");
	expect(
		await store.readLog({ kind: "run", commit: sha2, id: runRes.id }),
	).toBeUndefined();
	if (!runRes.localPath) throw new Error("missing run log path");
	rmSync(runRes.localPath);
	expect(
		await store.readLog({ kind: "run", commit: sha1, id: runRes.id }),
	).toBeUndefined();
	expect((await store.listRuns(sha1))[0].hasLog).toBe(false);
});

test("worktrees keep history and select the latest result per check and workflow", async () => {
	const commonDir = folder();
	const a = new LocalStore({ gitDir: folder(), commonDir });
	const b = new LocalStore({ gitDir: folder(), commonDir });
	const entry = { job: "deploy", reason: "needs secrets" };
	const first = {
		name: "ci.yml/unit",
		outcome: { status: "failed" as const, durationMs: 0, exitCode: 1 },
	};
	const second = {
		...first,
		outcome: { status: "passed" as const, durationMs: 2000 },
	};
	const lint = { ...first, name: "lint" };
	await a.writeChecks({
		sha: sha1,
		checks: [first, lint],
		logs: [{ name: "ci.yml/unit", log: "failed" }],
		notRun: { workflowFile: "ci.yml", entries: [entry] },
	});
	const oldLog = await b.readLog({
		kind: "check",
		commit: sha1,
		name: "ci.yml/unit",
	});
	expect(oldLog?.content).toBe("failed");
	const oldPath = oldLog?.localPath;
	await b.writeChecks({
		sha: sha1,
		checks: [],
		logs: [],
		notRun: {
			workflowFile: "other.yml",
			entries: [{ ...entry, job: "other" }],
		},
	});
	await b.writeChecks({
		sha: sha1,
		checks: [second],
		logs: [{ name: "ci.yml/unit", log: "ok" }],
		notRun: { workflowFile: "ci.yml", entries: [] },
	});
	expect(await a.listChecks(sha1)).toEqual({
		checks: [
			{ ...second, createdAt: expect.any(String) },
			{ ...lint, createdAt: expect.any(String) },
		],
		notRun: [{ ...entry, job: "other" }],
	});
	const latestLog = await a.readLog({
		kind: "check",
		commit: sha1,
		name: "ci.yml/unit",
	});
	expect(latestLog?.content).toBe("ok");
	expect(
		await a.readLog({
			kind: "check",
			commit: sha1.slice(0, 7) + "b".repeat(33),
			name: "ci.yml/unit",
		}),
	).toBeUndefined();
	const db = await openDatabase(join(commonDir, "lapdog"));
	expect(await db.select().from(checkResult)).toHaveLength(3);
	expect(await db.select().from(artifact)).toHaveLength(2);
	const path = latestLog?.localPath;
	if (!(path && oldPath)) throw new Error("missing paths");
	expect(path).not.toBe(oldPath);
	rmSync(path);
	expect(
		await a.readLog({ kind: "check", commit: sha1, name: "ci.yml/unit" }),
	).toBeUndefined();
	await db.$client.execute("update check_result set outcome='{}'");
	await expect(a.listChecks(sha1)).rejects.toThrow();
	db.$client.close();
	await Promise.all([a.close(), b.close()]);
});

test("concurrent initial writes migrate once and failed batches roll back all rows", async () => {
	const gitDir = folder();
	const stores = [new LocalStore({ gitDir }), new LocalStore({ gitDir })];
	const post = {
		name: "unit",
		outcome: { status: "passed" as const, durationMs: 0 },
	};
	await Promise.all(
		stores.map((store, i) =>
			store.writeChecks({
				sha: sha1,
				checks: [{ ...post, name: `unit${i}` }],
				logs: [],
			}),
		),
	);
	await expect(
		stores[0].writeChecks({
			sha: sha1,
			checks: [post, post],
			logs: [{ name: "unit", log: "rollback" }],
		}),
	).rejects.toThrow();
	const db = await openDatabase(join(gitDir, "lapdog"));
	expect(await db.select().from(checkRun)).toHaveLength(2);
	expect(await db.select().from(checkResult)).toHaveLength(2);
	expect(await db.select().from(artifact)).toEqual([]);
	expect((await db.$client.execute("pragma journal_mode")).rows[0][0]).toBe(
		"wal",
	);
	expect((await db.$client.execute("pragma busy_timeout")).rows[0][0]).toBe(
		5000,
	);
	db.$client.close();
	await Promise.all(stores.map((store) => store.close()));
});

test("refuses a database migrated by a newer lapdog", async () => {
	const dir = join(folder(), "lapdog");
	const db = await openDatabase(dir);
	await db.$client.execute(
		"insert into __drizzle_migrations (hash, created_at) values ('future', 9999999999999)",
	);
	db.$client.close();
	await expect(openDatabase(dir)).rejects.toThrow(/newer lapdog/);
});

test("a later write wins when two runs share a millisecond", async () => {
	const gitDir = folder();
	const store = new LocalStore({ gitDir });
	for (const durationMs of [1000, 2000, 3000])
		await store.writeChecks({
			sha: sha1,
			checks: [{ name: "unit", outcome: { status: "passed", durationMs } }],
			logs: [],
		});
	const db = await openDatabase(join(gitDir, "lapdog"));
	await db.$client.execute("update check_run set created_at = 1");
	db.$client.close();
	expect((await store.listChecks(sha1)).checks.map((c) => c.outcome)).toEqual([
		{ status: "passed", durationMs: 3000 },
	]);
	await store.close();
});
