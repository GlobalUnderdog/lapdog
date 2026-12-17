import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import type { RunRecord } from "../core/run-record.js";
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
	expect(store.readRunByPrefix(id)).toEqual({ id, record });
	expect(store.readRunByPrefix(id.slice(0, 3))).toEqual({ id, record });
	mkdirSync(join(dir, "lapdog", "runs", `${id}a`));
	expect(() => store.readRunByPrefix(id.slice(0, 3))).toThrow(/ambiguous/);
	expect(() => store.readRunByPrefix("../")).toThrow(/no record/);
});

test("a failed run write publishes nothing and cleans staging files", () => {
	const dir = folder();
	const store = new LocalStore({ gitDir: dir });
	const file = {
		name: "file",
		bytes: Buffer.from("data"),
		mediaType: "text/plain",
	};
	expect(() =>
		store.writeRun({ record: makeRun(), files: [file, file] }),
	).toThrow();
	expect(readdirSync(join(dir, "lapdog", "runs"))).toEqual([]);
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
		posts: [
			{
				context: "lapdog/ci.yml/test",
				state: "failure",
				description: "failed in 3s (exit 1)",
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
				status: "Changed",
				images: [{ label: "Diff", file: "btn-diff.png" }],
			},
		],
	});
	await store.writeScreenAttachments(sha1, {
		urls: { "btn-diff.png": "https://github.com/assets/1" },
		cloudUrl: "https://cloud.test/screens/1",
		storybookConfig: ".storybook",
	});

	const commit = await store.readCommit(sha1);
	expect(commit.checks).toEqual([
		{
			name: "ci.yml/test",
			post: {
				context: "lapdog/ci.yml/test",
				state: "failure",
				description: "failed in 3s (exit 1)",
			},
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
		attachments: {
			urls: { "btn-diff.png": "https://github.com/assets/1" },
			cloudUrl: "https://cloud.test/screens/1",
			storybookConfig: ".storybook",
		},
	});
	expect(await store.readCheckLog(sha1, "ci.yml/test")).toBe("boom\n");
	expect(await store.readRunLog(sha1, runRes.id)).toBe("migrated ok\n");
});
