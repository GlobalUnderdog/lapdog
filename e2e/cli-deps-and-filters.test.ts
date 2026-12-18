import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { createLocalStore } from "../src/lib/local-store.ts";
import {
	allOutput,
	git,
	makeRepo,
	readIfPresent,
	runChecks,
} from "./cli-helpers.ts";

describe("lapdog CLI contract: dependencies, run_if_changed, and copy", () => {
	test("MC-11 MC-18 MC-19 MC-20 MC-40 MC-41: schedules dependencies, blocks failures, and reruns required dependencies", async () => {
		const config = `checks:
  - name: base
    command: exit 2
  - name: other
    command: echo other
  - name: dependent
    command: echo dependent
    depends_on: [base, other]
  - name: transitive
    command: echo transitive
    depends_on: [dependent]
`;
		const repo = await makeRepo(config);
		const result = runChecks(repo, ["--jobs", "1"]);
		expect(result.status).toBe(1);
		expect(result.stdout).toContain("dependent   blocked  depends on base");
		expect(result.stdout).toContain(
			"transitive  blocked  depends on dependent",
		);
		expect(result.stdout).toContain("posted 4 Commit Statuses");
		const rerun = await makeRepo(`checks:
  - name: base
    command: echo base
  - name: unit
    command: echo unit
    depends_on: [base]
`);
		expect(runChecks(rerun, ["--only", "base"]).status).toBe(0);
		const rerunResult = runChecks(rerun, []);
		expect(rerunResult.status).toBe(0);
		expect(rerunResult.stdout).toContain("base  passed");
	});

	test("a dependent that becomes ready while later pending posts are in flight runs and posts once", async () => {
		const repo = await makeRepo(`checks:
  - name: dependent
    command: echo ran >> "$RUN_LOG"
    depends_on: [base]
  - name: base
    command: echo base
  - name: later
    command: echo later
`);
		const runLog = join(repo.dir, "..", `runs-${Date.now()}.log`);
		const postLog = join(repo.dir, "..", `posts-${Date.now()}.log`);
		const result = runChecks(repo, [], {
			RUN_LOG: runLog,
			GH_POST_LOG: postLog,
			GH_PENDING_DELAY: "1",
		});
		expect(result.status, allOutput(result)).toBe(0);
		expect((await readFile(runLog, "utf8")).match(/ran/g)).toHaveLength(1);
		const posts = await readFile(postLog, "utf8");
		expect(posts.match(/context=lapdog\/dependent/g)).toHaveLength(2); // one pending, one result
		expect(result.stdout.match(/dependent +passed/g)).toHaveLength(1);
	});

	test("MC-12 MC-13 MC-14 MC-15 MC-16 MC-17 MC-33 MC-34 MC-35 MC-36 MC-37 MC-38: rejects invalid list configurations with paths and fixes", {
		timeout: 30000,
	}, async () => {
		const cases = [
			[
				"checks:\n  unit: echo old\n",
				"checks must be a list; see usage.md for the list form",
			],
			[
				"checks:\n  - name: unit\n    command: echo ok\n    depends-on: [base]\n",
				"unknown field",
			],
			[
				"checks:\n  - name: unit\n    command: echo a\n  - name: unit\n    command: echo b\n",
				"listed twice",
			],
			[
				"checks:\n  - name: unit\n    command: echo ok\n    depends_on: [missing]\n",
				"not a Check",
			],
			[
				"checks:\n  - name: unit\n    command: echo ok\n    depends_on: [unit]\n",
				"Check itself",
			],
			[
				"checks:\n  - name: unit\n    command: echo ok\n    depends_on: [build]\n  - name: build\n    command: echo ok\n    depends_on: [unit]\n",
				"depends_on cycle",
			],
			["checks:\n  - name: bad name\n    command: '   '\n", "valid Check name"],
			["checks:\n  - name: unit\n    command: '   '\n", "has no command"],
			[
				"timeout: 0\nchecks:\n  - name: unit\n    command: echo ok\n",
				"positive finite",
			],
			["checks: []\n", "at least one Check"],
			[
				"bogus: true\nchecks:\n  - name: unit\n    command: echo ok\n",
				"unknown field",
			],
			[
				"checks:\n  - name: unit\n    command: echo ok\n    depends_on: nope\n",
				"depends_on must be a list",
			],
		] as const;
		for (const [config, message] of cases) {
			const repo = await makeRepo(config);
			const result = runChecks(repo);
			expect(result.status).toBe(1);
			expect(result.stderr).toContain(message);
		}
	});

	test("MC-22 MC-23 MC-24 MC-26 MC-27 MC-29 MC-30: run_if_changed matching", async () => {
		const config = `checks:
  - name: source
    command: "echo source"
    run_if_changed: ["src/**", "!src/generated/**"]
  - name: generated
    command: "touch generated-ran"
    run_if_changed: ["src/generated/**", "!src/generated/**"]
  - name: docs
    command: "echo docs"
    run_if_changed: ["docs/**"]
`;
		const repo = await makeRepo(config);
		git(["push", "-q", "origin", "HEAD:refs/heads/main"], repo.dir);
		await mkdir(join(repo.dir, "src"), { recursive: true });
		await mkdir(join(repo.dir, "src/generated"), { recursive: true });
		await writeFile(join(repo.dir, "src/app.ts"), "changed");
		await writeFile(join(repo.dir, "src/generated/out.ts"), "generated");
		git(["add", "."], repo.dir);
		git(["commit", "-qm", "source change"], repo.dir);
		const postLog = join(await mkdtemp(join(tmpdir(), "lapdog-p4-")), "posts");
		const result = runChecks(repo, ["--force"], { GH_POST_LOG: postLog });
		expect(result.status).toBe(0);
		expect(result.stdout).toMatch(/source\s+passed/);
		expect(result.stdout).toMatch(/generated\s+skipped {2}no matching changes/);
		expect(result.stdout).toMatch(/docs\s+skipped {2}no matching changes/);
		expect(existsSync(join(repo.dir, "generated-ran"))).toBe(false);
		const posts = await readFile(postLog, "utf8");
		expect(posts).toContain("state=success");
		expect(posts).toContain("context=lapdog/generated");
		expect(posts).toContain("description=no matching changes");
		const empty = await makeRepo(
			`checks:\n  - name: empty\n    command: echo bad\n    run_if_changed: []\n`,
		);
		const invalid = runChecks(empty);
		expect(invalid.status).toBe(1);
		expect(invalid.stderr).toContain(
			"run_if_changed must contain at least one glob",
		);
	});

	test("run_if_changed globs match dotfiles", async () => {
		const repo = await makeRepo(
			`checks:\n  - name: env\n    command: echo env\n    run_if_changed: [src/**]\n  - name: all\n    command: echo all\n    run_if_changed: ["**"]\n  - name: docs\n    command: echo docs\n    run_if_changed: [docs/**]\n`,
		);
		git(["push", "-q", "origin", "HEAD:refs/heads/main"], repo.dir);
		await mkdir(join(repo.dir, "src"));
		await writeFile(join(repo.dir, "src/.env"), "changed");
		await mkdir(join(repo.dir, ".github/workflows"), { recursive: true });
		await writeFile(join(repo.dir, ".github/workflows/ci.yml"), "changed");
		git(["add", "."], repo.dir);
		git(["commit", "-qm", "dotfile change"], repo.dir);
		const result = runChecks(repo);
		expect(result.status, allOutput(result)).toBe(0);
		expect(result.stdout).toMatch(/env\s+passed/);
		expect(result.stdout).toMatch(/all\s+passed/);
		expect(result.stdout).toMatch(/docs\s+skipped {2}no matching changes/);
	});

	test("MC-43 MC-44 MC-45: copy runs the Check in a fresh copy of its folder at the tested commit", async () => {
		const out = await mkdtemp(join(tmpdir(), "lapdog-copy-out-"));
		const config = `checks:
  - name: inside
    copy: ./app/
    command: 'ls -A > "$OUT/listing"; pwd > "$OUT/cwd"; printf %s "$LAPDOG_ROOT" > "$OUT/root"; cat committed.txt > "$OUT/content"'
  - name: kept
    copy: app
    command: 'pwd > "$OUT/kept-cwd"; echo kept-output; exit 3'
  - name: plain
    command: 'printf %s "$LAPDOG_ROOT" > "$OUT/plain-root"; pwd > "$OUT/plain-cwd"'
`;
		const repo = await makeRepo(config);
		await mkdir(join(repo.dir, "app/nested"), { recursive: true });
		await writeFile(
			join(repo.dir, ".gitignore"),
			"app/ignored.txt\napp/node_modules/\n",
		);
		await writeFile(join(repo.dir, "app/committed.txt"), "committed\n");
		await writeFile(join(repo.dir, "app/nested/deep.txt"), "deep\n");
		git(["add", "."], repo.dir);
		git(["commit", "-qm", "app"], repo.dir);
		const sha = git(["rev-parse", "HEAD"], repo.dir);
		// Ignored files keep the tree clean but must never reach the copy.
		await writeFile(join(repo.dir, "app/ignored.txt"), "ignored\n");
		await mkdir(join(repo.dir, "app/node_modules"), { recursive: true });
		await writeFile(join(repo.dir, "app/node_modules/dep.js"), "dep\n");
		const result = runChecks(repo, [], { OUT: out });
		expect(result.status).toBe(1);
		expect(result.stdout.split("\n")).toContain("inside  passed   1s");
		expect(result.stdout.split("\n")).toContain("kept    failed   1s  exit 3");
		expect(result.stdout.split("\n")).toContain("plain   passed   1s");
		// MC-43: only that folder's committed files, nothing from outside it.
		expect(
			(await readFile(join(out, "listing"), "utf8"))
				.split("\n")
				.filter(Boolean),
		).toEqual(["committed.txt", "nested"]);
		expect(await readFile(join(out, "content"), "utf8")).toBe("committed\n");
		const cwd = (await readFile(join(out, "cwd"), "utf8")).trim();
		expect(cwd.startsWith(join(repo.dir, ""))).toBe(false);
		// MC-44: LAPDOG_ROOT is the worktree, for copied and in-place Checks.
		const root = git(["rev-parse", "--show-toplevel"], repo.dir);
		expect(await readFile(join(out, "root"), "utf8")).toBe(root);
		expect(await readFile(join(out, "plain-root"), "utf8")).toBe(root);
		expect((await readFile(join(out, "plain-cwd"), "utf8")).trim()).toBe(root);
		// MC-45: deleted on success, kept and named in the log on failure.
		expect(existsSync(cwd)).toBe(false);
		const keptCwd = (await readFile(join(out, "kept-cwd"), "utf8")).trim();
		expect(existsSync(join(keptCwd, "committed.txt"))).toBe(true);
		const log = (
			await (
				await createLocalStore(repo.dir)
			).readLog({
				kind: "check",
				commit: sha,
				name: "kept",
			})
		)?.content;
		expect(log).toBe(`kept-output\nlapdog: copy of app kept in ${keptCwd}\n`);
		expect(result.stdout).toContain(`lapdog: copy of app kept in ${keptCwd}`);
	});

	test("MC-46: copy of a folder that is missing at the tested commit fails the Check without running it", async () => {
		const out = await mkdtemp(join(tmpdir(), "lapdog-copy-missing-"));
		const repo = await makeRepo(
			`checks:\n  - name: missing\n    copy: nope\n    command: 'touch "$OUT/ran"'\n  - name: file\n    copy: tracked.txt\n    command: 'touch "$OUT/ran"'\n`,
		);
		const result = runChecks(repo, [], { OUT: out });
		expect(result.status).toBe(1);
		expect(result.stdout.split("\n")).toContain("missing  failed   1s  exit 1");
		expect(result.stdout.split("\n")).toContain("file     failed   1s  exit 1");
		expect(result.stdout).toContain(
			`lapdog: copy: nope is not a folder at ${repo.sha.slice(0, 7)}; fix copy in lapdog.yml`,
		);
		expect(result.stdout).toContain(
			`lapdog: copy: tracked.txt is not a folder at ${repo.sha.slice(0, 7)}`,
		);
		expect(existsSync(join(out, "ran"))).toBe(false);
	});

	test("MC-47: rejects a copy path that is absolute, leaves the tree, or is not a string", async () => {
		for (const copy of ["/etc", "../outside", "app/../../x", "''", "3"]) {
			const repo = await makeRepo(
				`checks:\n  - name: unit\n    copy: ${copy}\n    command: echo ok\n`,
			);
			const result = runChecks(repo);
			expect(result.status, copy).toBe(1);
			expect(result.stderr, copy).toContain(
				"checks[0].copy: copy must be a folder path relative to the repository root, e.g. copy: packages/app",
			);
		}
	});

	test("MC-27: stale origin/main only causes extra Checks to run", async () => {
		const repo = await makeRepo(
			`checks:\n  - name: base\n    command: echo base\n    run_if_changed: [docs/**]\n  - name: source\n    command: echo source\n    run_if_changed: [src/**]\n`,
		);
		const branchPoint = repo.sha;
		git(["branch", "main", branchPoint], repo.dir);
		git(["switch", "main"], repo.dir);
		await mkdir(join(repo.dir, "docs"));
		await writeFile(join(repo.dir, "docs/base.md"), "base");
		git(["add", "."], repo.dir);
		git(["commit", "-qm", "default branch change"], repo.dir);
		git(["push", "-q", "origin", "main"], repo.dir);
		git(["switch", "-C", "feature/login", "main"], repo.dir);
		await mkdir(join(repo.dir, "src"));
		await writeFile(join(repo.dir, "src/app.ts"), "source");
		git(["add", "."], repo.dir);
		git(["commit", "-qm", "source change"], repo.dir);
		// Make origin/main stale: the actual branch point contains docs/base.md,
		// but origin/main is reset to the original commit.
		git(["push", "-qf", "origin", `${branchPoint}:refs/heads/main`], repo.dir);
		const result = runChecks(repo, ["--force"]);
		expect(result.status).toBe(0);
		expect(result.stdout).toMatch(/base\s+passed/);
		expect(result.stdout).toMatch(/source\s+passed/);
	});

	test("MC-25: no merge base runs every path-filtered Check", async () => {
		const repo = await makeRepo(
			`checks:\n  - name: filtered\n    command: echo ran\n    run_if_changed: [docs/**]\n`,
		);
		const result = runChecks(repo);
		expect(result.status).toBe(0);
		expect(result.stdout).toContain("filtered  passed");
	});

	test("MC-28: a stored path skip posts nothing", async () => {
		const repo = await makeRepo(
			`checks:\n  - name: docs\n    command: echo docs\n    run_if_changed: [docs/**]\n`,
		);
		git(["push", "-q", "origin", "HEAD:refs/heads/main"], repo.dir);
		await writeFile(join(repo.dir, "other.txt"), "unrelated");
		git(["add", "."], repo.dir);
		git(["commit", "-qm", "unrelated change"], repo.dir);
		const postLog = join(
			await mkdtemp(join(tmpdir(), "lapdog-p4-passed-")),
			"posts",
		);
		expect(runChecks(repo).status).toBe(0);
		const result = runChecks(repo, [], {
			GH_POST_LOG: postLog,
		});
		expect(result.status).toBe(0);
		expect(result.stdout).toContain("0 Checks run on");
		expect(result.stdout).toContain("no matching changes, reused");
		expect(await readIfPresent(postLog)).toBe("");
	});

	test("MC-29: every Check path-skipped posts success without all-already-passed", async () => {
		const repo = await makeRepo(
			`checks:\n  - name: docs\n    command: echo docs\n    run_if_changed: [docs/**]\n  - name: source\n    command: echo source\n    run_if_changed: [src/**]\n`,
		);
		git(["push", "-q", "origin", "HEAD:refs/heads/main"], repo.dir);
		await writeFile(join(repo.dir, "other.txt"), "unrelated");
		git(["add", "."], repo.dir);
		git(["commit", "-qm", "unrelated change"], repo.dir);
		const postLog = join(
			await mkdtemp(join(tmpdir(), "lapdog-p4-all-skipped-")),
			"posts",
		);
		const result = runChecks(repo, [], { GH_POST_LOG: postLog });
		expect(result.status).toBe(0);
		expect(result.stdout).toContain("no matching changes");
		expect(result.stdout).not.toContain("already passed on");
		const posts = await readFile(postLog, "utf8");
		expect(posts.match(/state=success/g)?.length).toBe(2);
	});

	test("MC-31: --only applies run_if_changed to a nonmatching selected Check", async () => {
		const repo = await makeRepo(
			`checks:\n  - name: docs\n    command: echo docs\n    run_if_changed: [docs/**]\n  - name: source\n    command: echo source\n    run_if_changed: [src/**]\n`,
		);
		git(["push", "-q", "origin", "HEAD:refs/heads/main"], repo.dir);
		await mkdir(join(repo.dir, "docs"));
		await writeFile(join(repo.dir, "docs/readme.md"), "docs");
		git(["add", "."], repo.dir);
		git(["commit", "-qm", "docs change"], repo.dir);
		const result = runChecks(repo, ["--only", "source"]);
		expect(result.status).toBe(0);
		expect(result.stdout).toMatch(/source\s+skipped {2}no matching changes/);
		expect(result.stdout).not.toMatch(/docs\s+(passed|skipped)/);
	});

	test("MC-32: precedence and dependency rerun", async () => {
		const repo = await makeRepo(
			`checks:\n  - name: build\n    command: echo build\n    run_if_changed: [src/**]\n  - name: unit\n    command: echo unit\n    depends_on: [build]\n    run_if_changed: [tests/**]\n`,
		);
		git(["push", "-q", "origin", "HEAD:refs/heads/main"], repo.dir);
		await mkdir(join(repo.dir, "tests"));
		await writeFile(join(repo.dir, "tests/unit.ts"), "changed");
		git(["add", "."], repo.dir);
		git(["commit", "-qm", "test change"], repo.dir);
		expect(runChecks(repo, ["--only", "build"]).status).toBe(0);
		const result = runChecks(repo, ["--only", "unit"]);
		expect(result.status).toBe(0);
		expect(result.stdout).toContain("build  passed");
		expect(result.stdout).toContain("unit   passed");
	});

	test("uses the resolved git directory for linked-worktree logs", async () => {
		const root = await makeRepo(
			'checks:\n  - name: unit\n    command: "echo linked"\n',
		);
		const linked = join(root.dir, "linked");
		git(["worktree", "add", "-qb", "linked-branch", linked], root.dir);
		const result = runChecks({ ...root, dir: linked });
		expect(result.status).toBe(0);
		expect(
			(
				await (
					await createLocalStore(root.dir)
				).readLog({
					kind: "check",
					commit: root.sha,
					name: "unit",
				})
			)?.content,
		).toContain("linked");
	});
});
