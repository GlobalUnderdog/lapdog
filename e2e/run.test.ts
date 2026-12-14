import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { runRecord } from "../src/run/store.ts";

const bin = join(process.cwd(), "bin/lapdog.js");
function fixture() {
	const base = mkdtempSync(join(tmpdir(), "lapdog-e2e-"));
	onTestFinished(() => rmSync(base, { recursive: true, force: true }));
	const cwd = join(base, "repo", "sub");
	mkdirSync(cwd, { recursive: true });
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
	git("init", "-q", "..");
	git("remote", "add", "origin", "https://github.com/example/project.git");
	const file = join(cwd, "message");
	writeFileSync(file, "first");
	git("add", ".");
	git(
		"-c",
		"user.name=Test",
		"-c",
		"user.email=t@example.com",
		"commit",
		"-qm",
		"initial",
	);
	const runs = join(base, "repo", ".git/lapdog/runs");
	const posts = join(base, "posts");
	writeFileSync(join(base, "gh"), '#!/bin/sh\necho "$*" >> "$POSTS"\n', {
		mode: 0o755,
	});
	const options = {
		cwd,
		env: { ...process.env, PATH: `${base}:${process.env.PATH}`, POSTS: posts },
	};
	const cli = (...args: string[]) =>
		spawnSync(process.execPath, [bin, ...args], {
			...options,
			encoding: "utf8",
		});
	const record = (id: string) =>
		runRecord.parse(
			JSON.parse(readFileSync(join(runs, id, "record.json"), "utf8")),
		);
	return { base, git, file, runs, posts, options, cli, record };
}

test("streams both channels, preserves argv and collects files", () => {
	const { runs, cli, record, posts } = fixture();
	const result = cli(
		"run",
		"--",
		"sh",
		"-c",
		'echo "$1"; echo oops >&2; cat "$LAPDOG_ROOT/sub/message" > "$LAPDOG_ATTACH_DIR/report.txt"',
		"sh",
		"--a b",
	);
	expect(result.status, result.stderr).toBe(0);
	expect(result.stdout).toBe("--a b\n");
	expect(result.stderr).toContain("oops");
	const [id] = readdirSync(runs);
	expect(record(id)).toMatchObject({
		command: { cwd: "sub" },
		cleanTree: true,
		outcome: "passed",
		exitCode: 0,
	});
	const read = (name: string) =>
		readFileSync(join(runs, id, "attachments", name), "utf8");
	expect(read("report.txt")).toBe("first");
	expect(read("output.log")).toContain("--a b");
	expect(read("output.log")).toContain("oops");
	expect(existsSync(posts)).toBe(false);
});

test("reports failures, timeout and invalid arguments", () => {
	const { cli, runs, record } = fixture();
	expect(cli("run", "--name", "bad/name", "--", "true").status).toBe(2);
	expect(cli("run", "--timeout", "0", "--", "true").status).toBe(2);
	expect(cli("run", "--", "sh", "-c", "exit 17").status).toBe(17);
	expect(
		cli("run", "--timeout", "0.1", "--", "sh", "-c", "sleep 30 & wait").status,
	).toBe(124);
	expect(readdirSync(runs).map(record)).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ outcome: "failed", exitCode: 17 }),
			expect.objectContaining({ outcome: "timed-out", exitCode: null }),
		]),
	);
});

test("posts statuses and reruns from a dirty branch without disturbing it", () => {
	const { cli, runs, record, posts, git, file } = fixture();
	const sha = git("rev-parse", "HEAD");
	const result = cli(
		"run",
		"--name",
		"read",
		"--status",
		"--",
		"cat",
		"message",
	);
	expect(result.status, result.stderr).toBe(0);
	const [id] = readdirSync(runs);
	git("switch", "-qc", "other");
	writeFileSync(file, "second");
	git(
		"-c",
		"user.name=Test",
		"-c",
		"user.email=t@example.com",
		"commit",
		"-qam",
		"second",
	);
	writeFileSync(file, "dirty");
	expect(cli("run", "--status", "--", "true").status).toBe(2);
	const replay = cli("rerun", id.slice(0, 6), "--status");
	expect(replay.status, replay.stderr).toBe(0);
	expect(replay.stdout).toBe("first");
	expect(replay.stderr).toContain(`matches ${id}: passed`);
	expect(readdirSync(runs).map(record)).toContainEqual(
		expect.objectContaining({ commit: sha, rerunOf: id, cleanTree: true }),
	);
	expect(git("branch", "--show-current")).toBe("other");
	expect(readFileSync(file, "utf8")).toBe("dirty");
	expect(git("worktree", "list").split("\n")).toHaveLength(1);
	const lines = readFileSync(posts, "utf8").trim().split("\n");
	expect(lines.map((line) => line.match(/state=(\w+)/)?.[1])).toEqual([
		"pending",
		"success",
		"pending",
		"success",
	]);
	for (const line of lines) {
		expect(line).toContain("context=lapdog/run/read");
		expect(line).toContain(`repos/example/project/statuses/${sha}`);
	}
});

test("warns about dirty inputs and compares a failing replay", () => {
	const { cli, runs, record, file, git, posts } = fixture();
	writeFileSync(file, "dirty");
	expect(cli("run", "--", "grep", "dirty", "message").status).toBe(0);
	const [id] = readdirSync(runs);
	expect(record(id).cleanTree).toBe(false);
	const replay = cli("rerun", "--status", id);
	expect(replay.status).toBe(1);
	expect(replay.stderr).toContain("uncommitted changes");
	expect(replay.stderr).toContain(`differs from ${id}: was passed, now failed`);
	expect(readFileSync(posts, "utf8")).toContain("state=failure");
	expect(git("worktree", "list").split("\n")).toHaveLength(1);
});

test("Ctrl-C cancels a rerun, clears pending and removes its worktree", async () => {
	const { cli, runs, options, posts, git, file } = fixture();
	writeFileSync(file, "dirty");
	expect(
		cli(
			"run",
			"--",
			"sh",
			"-c",
			"grep -q dirty message || { echo ready; sleep 30; }",
		).status,
	).toBe(0);
	const [id] = readdirSync(runs);
	const child = spawn(
		process.execPath,
		[bin, "rerun", "--status", id],
		options,
	);
	const closed = once(child, "close");
	await once(child.stdout, "data");
	child.kill("SIGINT");
	expect((await closed)[0]).toBe(130);
	expect(readdirSync(runs)).toEqual([id]);
	expect(readFileSync(posts, "utf8")).toContain("state=error");
	expect(git("worktree", "list").split("\n")).toHaveLength(1);
});
