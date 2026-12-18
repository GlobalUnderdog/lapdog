import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
	allOutput,
	BIN,
	git,
	makeRepo,
	REAL_GIT,
	runChecks,
	runCli,
} from "./cli-helpers.ts";

describe("lapdog CLI contract: basics and preflight", () => {
	test("MC-21: --help matches usage.md byte for byte and prints the version", async () => {
		const docs = await readFile("docs/context/usage.md", "utf8");
		const expected = docs.match(/\$ lapdog checks --help\n([\s\S]*?)```/)?.[1];
		expect(expected).toBeDefined();
		const result = spawnSync(process.execPath, [BIN, "checks", "--help"], {
			encoding: "utf8",
		});
		expect(result.status).toBe(0);
		expect(result.stdout).toBe(expected);
		const { version: packageVersion } = JSON.parse(
			await readFile(new URL("../package.json", import.meta.url), "utf8"),
		);
		const version = spawnSync(process.execPath, [BIN, "--version"], {
			encoding: "utf8",
		});
		expect(version.status).toBe(0);
		expect(version.stdout).toBe(`${packageVersion}\n`);
		const shortVersion = spawnSync(process.execPath, [BIN, "-V"], {
			encoding: "utf8",
		});
		expect(shortVersion.stdout).toBe(`${packageVersion}\n`);
		const shortHelp = spawnSync(process.execPath, [BIN, "-h"], {
			encoding: "utf8",
		});
		expect(shortHelp.status).toBe(0);
		expect(shortHelp.stdout).toContain("Usage: lapdog <command> [options]");
		expect(shortHelp.stdout).toContain("checks");
		expect(shortHelp.stdout).toContain("screens");
	});

	test("requires the checks subcommand", async () => {
		const repo = await makeRepo();
		for (const [args, message] of [
			[[], "Usage: lapdog <command> [options]"],
			[["--only", "unit"], "error: unknown option '--only'"],
		] as const) {
			const result = runCli(repo, [...args]);
			expect(result.status, allOutput(result)).toBe(2);
			expect(result.stdout).toBe("");
			expect(result.stderr).toContain(message);
		}
	});

	test("runs checks through the explicit checks command", async () => {
		const repo = await makeRepo();
		const result = runCli(repo, ["checks", "--only", "unit"]);
		expect(result.status, allOutput(result)).toBe(0);
		expect(result.stdout).toContain("posted 1 Commit Status");
	});

	test("routes screens options to Visual Diff and writes a local report", async () => {
		const repo = await makeRepo();
		const out = join(
			await mkdtemp(join(tmpdir(), "lapdog-screens-")),
			"report",
		);
		const help = runCli(repo, ["screens", "--help"]);
		expect(help.status, allOutput(help)).toBe(0);
		expect(help.stdout).toContain("Usage: lapdog screens [options]");
		const result = runCli(repo, [
			"screens",
			"--base",
			"HEAD",
			"--dry-run",
			"--out",
			out,
		]);
		expect(result.status, allOutput(result)).toBe(0);
		expect(await readFile(join(out, "comment.md"), "utf8")).toContain(
			"## Visual Diff",
		);
	});

	test("returns exit 2 and exact errors for argument failures", () => {
		for (const [args, message] of [
			[["--forse"], "error: unknown option '--forse'\n(Did you mean --force?)"],
			[
				["unit"],
				"error: too many arguments for 'checks'. Expected 0 arguments but got 1: unit.",
			],
			[
				["--jobs", "0"],
				'error: invalid value "0" for --jobs; use a positive integer, such as --jobs 4',
			],
			[["--lock"], "error: option '--lock <path>' argument missing"],
			[
				["--lock", "/tmp/a.lock", "--no-lock"],
				"error: use --no-lock or --lock, not both",
			],
		] as const) {
			const result = spawnSync(process.execPath, [BIN, "checks", ...args], {
				encoding: "utf8",
			});
			expect(result.status).toBe(2);
			expect(result.stderr.trim()).toBe(message);
		}
	});

	test("reports dirty tree and default branch without starting", async () => {
		const dirty = await makeRepo();
		await mkdir(join(dirty.dir, "src"));
		await writeFile(join(dirty.dir, "src/login.ts"), "clean");
		git(["add", "src/login.ts"], dirty.dir);
		git(["commit", "-qm", "add login"], dirty.dir);
		await writeFile(join(dirty.dir, "src/login.ts"), "dirty");
		await writeFile(join(dirty.dir, "notes.txt"), "dirty");
		let result = runChecks(dirty);
		expect(result.status).toBe(1);
		expect(result.stderr.trim()).toBe(
			"error: 2 uncommitted changes (src/login.ts, notes.txt); run git commit or git stash, then lapdog checks",
		);
		const main = await makeRepo(
			"checks:\n  - name: unit\n    command: echo ok\n",
			"main",
		);
		result = runChecks(main);
		expect(result.status).toBe(1);
		expect(result.stderr.trim()).toBe(
			"error: on default branch main; run git switch -c <branch>, then lapdog checks",
		);
	});

	test("rejects unsafe check names before creating logs", async () => {
		const repo = await makeRepo(
			'checks:\n  - name: "../../victim"\n    command: echo bad\n',
		);
		const result = runChecks(repo);
		expect(result.status).toBe(1);
		expect(result.stderr.trim()).toBe(
			'error: lapdog.yml is invalid\nchecks[0].name: "../../victim" is not a valid Check name; use letters, numbers, ., _, or -, and never ".."',
		);
		expect(existsSync(join(repo.dir, "..", "victim"))).toBe(false);
	});

	test("reports missing token and invalid configuration exactly", async () => {
		const noToken = await makeRepo();
		let result = runChecks(noToken, [], { GH_NO_TOKEN: "1" });
		expect(result.status).toBe(1);
		expect(result.stderr.trim()).toBe(
			"error: no GitHub token; run gh auth login, then lapdog checks",
		);
		const invalid = await makeRepo("checks:\n  - name: unit\n    timeout: 2\n");
		result = runChecks(invalid);
		expect(result.status).toBe(1);
		expect(result.stderr.trim()).toBe(
			"error: lapdog.yml is invalid\nchecks[0].command: has no command; add one, e.g. command: pnpm test",
		);
	});

	test("reports push rejection and credential failures", async () => {
		const rejected = await makeRepo();
		git(["push", "-q", "-u", "origin", "feature/login"], rejected.dir);
		const other = join(await mkdtemp(join(tmpdir(), "lapdog-other-")), "other");
		execFileSync("git", [
			"clone",
			"-q",
			"-b",
			"feature/login",
			rejected.remote,
			other,
		]);
		git(["config", "user.email", "other@example.com"], other);
		git(["config", "user.name", "Other"], other);
		await writeFile(join(other, "other.txt"), "other");
		git(["add", "."], other);
		git(["commit", "-qm", "other"], other);
		git(["push", "-q", "origin", "feature/login"], other);
		await writeFile(join(rejected.dir, "local.txt"), "local");
		git(["add", "."], rejected.dir);
		git(["commit", "-qm", "local"], rejected.dir);
		let result = runChecks(rejected);
		if (result.status !== 1)
			throw new Error(`rejection failed: ${result.stderr} ${result.stdout}`);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain(
			"error: push of feature/login rejected, origin has newer commits; run git pull --rebase, then lapdog checks",
		);
		const credentials = await makeRepo();
		const shim = join(credentials.fakeBin, "git");
		await writeFile(
			shim,
			`#!/bin/sh
case " $* " in *" push "*) echo "fatal: could not read Username for 'https://github.com'" >&2; exit 128;; esac
exec ${REAL_GIT} "$@"
`,
		);
		await chmod(shim, 0o755);
		result = runChecks(credentials, []);
		// The repository's git executable is used through PATH; use a remote that forces the shim path.
		expect(result.status).toBe(1);
		expect(allOutput(result)).toContain(
			"error: push to origin needs credentials; run gh auth setup-git, then lapdog checks",
		);
	});

	test("--no-push uses the GitHub commit API and reports missing commits", async () => {
		const repo = await makeRepo();
		const result = runChecks(repo, ["--no-push"], { GH_COMMIT_MISSING: "1" });
		expect(result.status).toBe(1);
		expect(result.stderr.trim()).toBe(
			`error: ${repo.sha.slice(0, 7)} is not on GitHub; run lapdog checks without --no-push`,
		);
	});
});
