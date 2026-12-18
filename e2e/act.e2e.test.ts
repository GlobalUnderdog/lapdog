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
import { join } from "node:path";
import dedent from "dedent";
import { afterEach, describe, expect, test } from "vitest";

// Real act + Docker end-to-end test. Runs only in the public repo's GitHub CI
// where Linux runners with Docker are free, gated by LAPDOG_ACT_E2E=1.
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

describe.runIf(process.env.LAPDOG_ACT_E2E === "1")(
	"lapdog checks --from-workflow (real act + Docker)",
	() => {
		test("runs a workflow with a Linux matrix, Postgres service, secret job, and macOS job", async () => {
			const root = await mkdtemp(join(tmpdir(), "lapdog-act-e2e-"));
			tempDirs.push(root);
			const origin = join(root, "origin.git");
			const repo = join(root, "repo");
			const binDir = join(root, "bin");
			const ghLog = join(root, "gh-posts.jsonl");
			await mkdir(origin, { recursive: true });
			await mkdir(repo, { recursive: true });
			await mkdir(binDir, { recursive: true });

			git(["init", "--bare", "-q", "-b", "main"], origin);
			git(["init", "-q", "-b", "main"], repo);
			git(["config", "user.name", "Act E2E"], repo);
			git(["config", "user.email", "act-e2e@example.com"], repo);
			git(["remote", "add", "origin", origin], repo);
			await writeFile(join(repo, "README.md"), "# act e2e\n");
			git(["add", "."], repo);
			git(["commit", "-q", "-m", "init"], repo);
			git(["push", "-q", "-u", "origin", "main"], repo);
			git(["switch", "-q", "-c", "feat/act-e2e"], repo);

			const workflow = dedent`
					name: CI
					on:
					  pull_request:
					jobs:
					  matrix-check:
					    runs-on: ubuntu-latest
					    strategy:
					      matrix:
					        variant: [alpha, beta]
					    steps:
					      - run: echo "variant=\${{ matrix.variant }}"
					  db-check:
					    runs-on: ubuntu-latest
					    needs: matrix-check
					    services:
					      postgres:
					        image: postgres:16-alpine
					        env:
					          POSTGRES_PASSWORD: test
					        ports:
					          - 5432:5432
					    steps:
					      - run: echo "db service ready"
					  secret-e2e:
					    runs-on: ubuntu-latest
					    env:
					      DATABASE_URL: \${{ secrets.DATABASE_URL }}
					    steps:
					      - run: echo "should not run"
					  macos-check:
					    runs-on: macos-latest
					    steps:
					      - run: echo "should not run"
				`;

			await mkdir(join(repo, ".github/workflows"), { recursive: true });
			await writeFile(join(repo, ".github/workflows/ci.yml"), workflow);
			git(["add", "."], repo);
			git(["commit", "-q", "-m", "add workflow"], repo);
			git(
				[
					"config",
					`url.${origin}.insteadOf`,
					"https://github.com/rin/parser.git",
				],
				repo,
			);
			git(
				["remote", "set-url", "origin", "https://github.com/rin/parser.git"],
				repo,
			);

			const fakeGh = join(binDir, "gh");
			await writeFile(
				fakeGh,
				dedent`
						#!/usr/bin/env node
						const fs = require("node:fs");
						const args = process.argv.slice(2);
						const logFile = process.env.FAKE_GH_LOG;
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
							if (endpoint.includes("/commits/") && endpoint.includes("/status")) {
								console.log(JSON.stringify({ statuses: [] }));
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
				{
					cwd: repo,
					env: {
						...process.env,
						PATH: `${binDir}:${process.env.PATH ?? ""}`,
						FAKE_GH_LOG: ghLog,
					},
					encoding: "utf8",
					timeout: 600_000,
				},
			);

			expect(res.status, res.stderr).toBe(0);
			expect(res.stdout).toContain("ci.yml/matrix-check");
			expect(res.stdout).toContain("ci.yml/db-check");
			expect(res.stdout).toContain(
				"ci.yml/secret-e2e    not run  needs secret DATABASE_URL",
			);
			expect(res.stdout).toContain(
				"ci.yml/macos-check   not run  runs-on macos-latest",
			);
			expect(res.stdout).toContain("all 2 Checks passed, 2 not run");

			const posts = (await readFile(ghLog, "utf8"))
				.trim()
				.split("\n")
				.map((l) => JSON.parse(l) as { context: string; state: string });
			expect(
				posts.some(
					(p) =>
						p.context === "lapdog/ci.yml/matrix-check" && p.state === "success",
				),
			).toBe(true);
			expect(
				posts.some(
					(p) =>
						p.context === "lapdog/ci.yml/db-check" && p.state === "success",
				),
			).toBe(true);
			expect(posts.some((p) => p.context.includes("secret-e2e"))).toBe(false);
			expect(posts.some((p) => p.context.includes("macos-check"))).toBe(false);
		}, 600_000);
	},
);
