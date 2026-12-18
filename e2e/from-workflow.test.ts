import { execFileSync, spawnSync } from "node:child_process";
import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import dedent from "dedent";
import { afterEach, describe, expect, test } from "vitest";
import YAML from "yaml";
import { createLocalStore } from "../src/lib/local-store.ts";

const BIN = join(process.cwd(), "bin/lapdog.js");
const tempDirs: string[] = [];

afterEach(async () => {
	for (const dir of tempDirs.splice(0)) {
		await rm(dir, { recursive: true, force: true });
	}
});

function git(args: string[], cwd: string): string {
	return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

async function createRepoFixture(workflowYaml: string) {
	const root = await mkdtemp(join(tmpdir(), "lapdog-wf-e2e-"));
	tempDirs.push(root);
	const origin = join(root, "origin.git");
	const repo = join(root, "repo");
	const binDir = join(root, "bin");
	const actTmp = join(root, "act-tmp");
	const ghLog = join(root, "gh-posts.jsonl");
	const actCapture = join(root, "act-capture.json");
	await mkdir(origin, { recursive: true });
	await mkdir(repo, { recursive: true });
	await mkdir(binDir, { recursive: true });
	await mkdir(actTmp, { recursive: true });

	git(["init", "--bare", "-q", "-b", "main"], origin);
	git(["init", "-q", "-b", "main"], repo);
	git(["config", "user.name", "Test"], repo);
	git(["config", "user.email", "test@example.com"], repo);
	git(["remote", "add", "origin", origin], repo);
	// Make repoSlug() see a GitHub slug while push still goes to local bare origin
	await writeFile(join(repo, "README.md"), "# test\n");
	git(["add", "."], repo);
	git(["commit", "-q", "-m", "init"], repo);
	git(["push", "-q", "-u", "origin", "main"], repo);
	git(["switch", "-q", "-c", "feat/workflow"], repo);

	await mkdir(join(repo, ".github/workflows"), { recursive: true });
	await writeFile(join(repo, ".github/workflows/ci.yml"), workflowYaml);
	git(["add", "."], repo);
	git(["commit", "-q", "-m", "add workflow"], repo);
	const sha = git(["rev-parse", "HEAD"], repo);

	// Fake gh CLI: supports auth token, status posting, pr list
	const fakeGh = join(binDir, "gh");
	await writeFile(
		fakeGh,
		dedent`
			#!/usr/bin/env node
			const fs = require("node:fs");
			const args = process.argv.slice(2);
			const logFile = process.env.FAKE_GH_LOG;
			if (args[0] === "auth" && args[1] === "token") {
				console.log("fake-token");
				process.exit(0);
			}
			if (args[0] === "auth" && args[1] === "status") process.exit(0);
			if (args[0] === "pr" && args[1] === "list") {
				console.log("[]");
				process.exit(0);
			}
			if (args[0] === "api") {
				const endpoint = args.find((a) => a.startsWith("repos/") || a.startsWith("/repos/")) || "";
				if (endpoint.includes("/statuses/")) {
					const post = {};
					for (let i = 0; i < args.length; i++) {
						if (args[i] === "-f" && args[i + 1]) {
							const idx = args[i + 1].indexOf("=");
							post[args[i + 1].slice(0, idx)] = args[i + 1].slice(idx + 1);
						}
					}
					fs.appendFileSync(logFile, JSON.stringify(post) + String.fromCharCode(10));
					console.log("{}");
					process.exit(0);
				}
				if (endpoint.includes("/pulls")) {
					process.exit(0);
				}
				console.log("{}");
				process.exit(0);
			}
			process.exit(0);
		`,
	);
	await chmod(fakeGh, 0o755);

	// Fake docker CLI
	const fakeDocker = join(binDir, "docker");
	await writeFile(
		fakeDocker,
		dedent`
			#!/bin/sh
			if [ "$1" = "info" ]; then exit 0; fi
			if [ "$1" = "image" ] && [ "$2" = "inspect" ]; then exit 0; fi
			if [ "$1" = "pull" ]; then exit 0; fi
			exit 0
		`,
	);
	await chmod(fakeDocker, 0o755);

	// Point origin URL to a GitHub-like URL using git insteadOf rewrite to local bare origin
	git(
		["config", `url.${origin}.insteadOf`, "https://github.com/rin/parser.git"],
		repo,
	);
	git(
		["remote", "set-url", "origin", "https://github.com/rin/parser.git"],
		repo,
	);

	return { root, repo, binDir, actTmp, ghLog, actCapture, sha };
}

async function installFakeAct(
	binDir: string,
	events: Array<Record<string, unknown>>,
	exitCode = 0,
) {
	const fakeAct = join(binDir, "act");
	await writeFile(
		fakeAct,
		dedent`
			#!/usr/bin/env node
			const fs = require("node:fs");
			const path = require("node:path");
			const args = process.argv.slice(2);
			if (args[0] === "--version") {
				console.log("act version 0.2.99");
				process.exit(0);
			}
			const wfIdx = args.indexOf("-W");
			const wfPath = wfIdx >= 0 ? args[wfIdx + 1] : undefined;
			const capture = process.env.FAKE_ACT_CAPTURE;
			if (capture && wfPath) {
				fs.writeFileSync(
					capture,
					JSON.stringify({
						args,
						cwd: process.cwd(),
						workflow: fs.readFileSync(path.join(process.cwd(), wfPath), "utf8"),
					}),
				);
			}
			const events = ${JSON.stringify(events)};
			for (const ev of events) {
				console.log(JSON.stringify(ev));
			}
			process.exit(${exitCode});
		`,
	);
	await chmod(fakeAct, 0o755);
}

describe("lapdog checks --from-workflow (fake act)", () => {
	const sampleWorkflow = dedent`
		name: CI
		on:
		  pull_request:
		jobs:
		  lint:
		    runs-on: ubuntu-latest
		    steps:
		      - run: pnpm lint
		  test:
		    runs-on: ubuntu-latest
		    needs: lint
		    timeout-minutes: 10
		    steps:
		      - run: pnpm test
		  e2e:
		    runs-on: ubuntu-latest
		    env:
		      DATABASE_URL: \${{ secrets.DATABASE_URL }}
		    steps:
		      - run: pnpm e2e
		  macos-test:
		    runs-on: macos-latest
		    steps:
		      - run: pnpm test
	`;

	test("runs runnable jobs through trimmed workflow, marks not-run jobs, posts statuses, and reuses on second run", async () => {
		const fx = await createRepoFixture(sampleWorkflow);
		await installFakeAct(fx.binDir, [
			{ jobID: "lint", msg: "running lint" },
			{ jobID: "lint", jobResult: "success", msg: "lint succeeded" },
			{ jobID: "test", msg: "running test" },
			{ jobID: "test", jobResult: "success", msg: "test succeeded" },
		]);

		const env = {
			...process.env,
			PATH: `${fx.binDir}:${process.env.PATH ?? ""}`,
			FAKE_GH_LOG: fx.ghLog,
			FAKE_ACT_CAPTURE: fx.actCapture,
			LAPDOG_ACT_TMPDIR: fx.actTmp,
		};

		const first = spawnSync(
			process.execPath,
			[
				BIN,
				"checks",
				"--from-workflow",
				".github/workflows/ci.yml",
				"--no-lock",
				"--no-upload",
			],
			{ cwd: fx.repo, env, encoding: "utf8" },
		);

		expect(first.status).toBe(0);
		expect(first.stdout).toContain("ci.yml/lint");
		expect(first.stdout).toContain("ci.yml/test");
		expect(first.stdout).toContain(
			"ci.yml/e2e         not run  needs secret DATABASE_URL",
		);
		expect(first.stdout).toContain(
			"ci.yml/macos-test  not run  runs-on macos-latest",
		);
		expect(first.stdout).toContain(
			`posted 2 Commit Statuses to rin/parser ${fx.sha.slice(0, 7)}; all 2 Checks passed, 2 not run`,
		);

		// Verify trimmed workflow passed to act
		const captured = JSON.parse(await readFile(fx.actCapture, "utf8")) as {
			args: string[];
			cwd: string;
			workflow: string;
		};
		expect(captured.cwd).toBe(join(fx.actTmp, "parser"));
		expect(captured.args).toContain("pull_request");
		expect(captured.args).toContain("--json");
		expect(captured.args).toContain("--container-daemon-socket");
		const trimmed = YAML.parse(captured.workflow) as {
			jobs: Record<string, { "timeout-minutes"?: number }>;
		};
		expect(Object.keys(trimmed.jobs)).toEqual(["lint", "test"]);
		expect(trimmed.jobs.lint["timeout-minutes"]).toBe(30);
		expect(trimmed.jobs.test["timeout-minutes"]).toBe(10);

		// Verify Commit Statuses posted (only runnable jobs, never Not Run jobs)
		const posts = (await readFile(fx.ghLog, "utf8"))
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l) as { context: string; state: string });
		const contexts = new Set(posts.map((p) => p.context));
		expect(contexts).toEqual(
			new Set(["lapdog/ci.yml/lint", "lapdog/ci.yml/test"]),
		);

		const store = await createLocalStore(fx.repo);
		expect(
			(
				await store.readLog({
					kind: "check",
					commit: fx.sha,
					name: "ci.yml/lint",
				})
			)?.content,
		).toContain("lint succeeded");
		expect((await store.listChecks(fx.sha)).notRun).toEqual([
			{ job: "ci.yml/e2e", reason: "needs secret DATABASE_URL" },
			{ job: "ci.yml/macos-test", reason: "runs-on macos-latest" },
		]);

		// Second run reuses passing Checks and still shows Not Run jobs
		const second = spawnSync(
			process.execPath,
			[
				BIN,
				"checks",
				"--from-workflow",
				".github/workflows/ci.yml",
				"--no-lock",
				"--no-upload",
			],
			{ cwd: fx.repo, env, encoding: "utf8" },
		);
		expect(second.status).toBe(0);
		expect(second.stdout).toContain("reused");
		expect(second.stdout).toContain(
			"ci.yml/e2e         not run  needs secret DATABASE_URL",
		);
		expect(second.stdout).toContain("0 Checks run");
	});

	test("a forced act error replaces a pass and runs again", async () => {
		const fx = await createRepoFixture(sampleWorkflow);
		const env = {
			...process.env,
			PATH: `${fx.binDir}:${process.env.PATH}`,
			FAKE_GH_LOG: fx.ghLog,
			LAPDOG_ACT_TMPDIR: fx.actTmp,
		};
		const run = (...args: string[]) =>
			spawnSync(
				process.execPath,
				[
					BIN,
					"checks",
					"--from-workflow",
					".github/workflows/ci.yml",
					"--no-lock",
					"--no-upload",
					"--only",
					"ci.yml/lint",
					...args,
				],
				{ cwd: fx.repo, env, encoding: "utf8" },
			);
		const pass = [{ jobID: "lint", jobResult: "success", msg: "passed" }];
		await installFakeAct(fx.binDir, pass);
		const first = run();
		expect(first.status, first.stderr).toBe(0);
		await installFakeAct(fx.binDir, [], 1);
		expect(run("--force").status).toBe(1);
		await installFakeAct(fx.binDir, pass);
		const retry = run();
		expect(retry.stderr).toContain("latest result is error");
		expect(retry.stdout).not.toContain("reused");
		expect(retry.status).toBe(0);
	});
	test("blocks downstream job when upstream job fails", async () => {
		const fx = await createRepoFixture(sampleWorkflow);
		await installFakeAct(
			fx.binDir,
			[
				{ jobID: "lint", msg: "lint error" },
				{ jobID: "lint", jobResult: "failure", msg: "lint failed" },
			],
			1,
		);
		const env = {
			...process.env,
			PATH: `${fx.binDir}:${process.env.PATH ?? ""}`,
			FAKE_GH_LOG: fx.ghLog,
			LAPDOG_ACT_TMPDIR: fx.actTmp,
		};
		const res = spawnSync(
			process.execPath,
			[
				BIN,
				"checks",
				"--from-workflow",
				".github/workflows/ci.yml",
				"--no-lock",
				"--no-upload",
			],
			{ cwd: fx.repo, env, encoding: "utf8" },
		);
		expect(res.status).toBe(1);
		expect(res.stdout).toContain("ci.yml/lint");
		expect(res.stdout).toContain("failed");
		expect(res.stdout).toContain("blocked  depends on ci.yml/lint");
		expect(res.stdout).toContain("2 of 2 Checks failed, 2 not run");
	});

	test("exits 1 with install hint when act is missing", async () => {
		const fx = await createRepoFixture(sampleWorkflow);
		// Keep node reachable for the fake gh (#!/usr/bin/env node) while leaving
		// act off PATH; docker is on /usr/bin, so checkDocker still passes.
		const nodeDir = dirname(process.execPath);
		const env = {
			...process.env,
			PATH: `${fx.binDir}:${nodeDir}:/usr/bin:/bin`,
			FAKE_GH_LOG: fx.ghLog,
		};
		const res = spawnSync(
			process.execPath,
			[
				BIN,
				"checks",
				"--from-workflow",
				".github/workflows/ci.yml",
				"--no-lock",
				"--no-upload",
			],
			{ cwd: fx.repo, env, encoding: "utf8" },
		);
		expect(res.status).toBe(1);
		expect(res.stderr).toContain("act >= 0.2.99 is required");
	});
});
