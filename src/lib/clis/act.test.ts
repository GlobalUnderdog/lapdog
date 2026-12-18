import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterEach, describe, expect, it } from "vitest";
import { buildActArgs, isVersionAtLeast, runActProcess } from "./act.js";

const tempDirs: string[] = [];
const originalPath = process.env.PATH;
const originalGithubToken = process.env.GITHUB_TOKEN;

afterEach(async () => {
	process.env.PATH = originalPath;
	if (originalGithubToken === undefined) {
		delete process.env.GITHUB_TOKEN;
	} else {
		process.env.GITHUB_TOKEN = originalGithubToken;
	}
	for (const dir of tempDirs.splice(0)) {
		await rm(dir, { recursive: true, force: true });
	}
});

async function installFakeAct(scriptBody: string): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "lapdog-fake-act-"));
	tempDirs.push(dir);
	const actPath = join(dir, "act");
	await writeFile(actPath, `#!/bin/sh\n${scriptBody}\n`, "utf8");
	await chmod(actPath, 0o755);
	process.env.PATH = `${dir}:${originalPath ?? ""}`;
	return dir;
}

describe("buildActArgs", () => {
	it("builds act argv with event, workflow, json, no docker socket, concurrency, and platforms", () => {
		expect(
			buildActArgs({
				event: "pull_request",
				workflowPath: ".github/workflows/ci.yml",
				jobs: 2,
				platforms: [
					{
						label: "ubuntu-latest",
						image: "catthehacker/ubuntu:act-latest",
					},
					{
						label: "ubuntu-24.04",
						image: "catthehacker/ubuntu:act-latest",
					},
				],
			}),
		).toEqual([
			"pull_request",
			"-W",
			".github/workflows/ci.yml",
			"--json",
			"--container-daemon-socket",
			"-",
			"--concurrent-jobs",
			"2",
			"-P",
			"ubuntu-latest=catthehacker/ubuntu:act-latest",
			"-P",
			"ubuntu-24.04=catthehacker/ubuntu:act-latest",
		]);
	});

	it("omits --concurrent-jobs when jobs is undefined", () => {
		const args = buildActArgs({
			event: "push",
			workflowPath: ".github/workflows/ci.yml",
			platforms: [
				{ label: "ubuntu-latest", image: "catthehacker/ubuntu:act-latest" },
			],
		});
		expect(args).not.toContain("--concurrent-jobs");
	});
});

describe("isVersionAtLeast", () => {
	it("compares semver versions from act --version output", () => {
		expect(isVersionAtLeast("act version 0.2.99", "0.2.99")).toBe(true);
		expect(isVersionAtLeast("act version 0.2.100", "0.2.99")).toBe(true);
		expect(isVersionAtLeast("act version 0.3.0", "0.2.99")).toBe(true);
		expect(isVersionAtLeast("act version 0.2.74", "0.2.99")).toBe(false);
		expect(isVersionAtLeast("unknown", "0.2.99")).toBe(false);
	});
});

describe("runActProcess", () => {
	it("streams json lines from fake act and strips GITHUB_TOKEN", async () => {
		const line1 = JSON.stringify({ jobID: "lint", msg: "token=TOK" });
		const line2 = JSON.stringify({
			jobID: "lint",
			jobResult: "success",
			msg: "done",
		});
		const dir = await installFakeAct(
			[
				'tok="$GITHUB_TOKEN"',
				'if [ -z "$tok" ]; then tok=unset; fi',
				`echo '${line1}' | sed "s/TOK/$tok/"`,
				`echo '${line2}' >&2`,
			].join("\n"),
		);
		process.env.GITHUB_TOKEN = "should-not-leak";
		const lines: string[] = [];
		const result = await runActProcess({
			args: ["pull_request", "-W", "ci.yml", "--json"],
			cwd: dir,
			timeoutMs: 5_000,
			onLine: (line) => lines.push(line),
		});
		expect(result).toEqual({ code: 0, timedOut: false, aborted: false });
		expect(lines).toEqual([
			'{"jobID":"lint","msg":"token=unset"}',
			'{"jobID":"lint","jobResult":"success","msg":"done"}',
		]);
	});

	it("enforces the backstop timeout", async () => {
		const dir = await installFakeAct("sleep 10");
		const result = await runActProcess({
			args: [],
			cwd: dir,
			timeoutMs: 100,
			onLine: () => undefined,
		});
		expect(result.timedOut).toBe(true);
		expect(result.aborted).toBe(false);
	});

	it("aborts the act process group when signal fires", async () => {
		const dir = await installFakeAct("sleep 10");
		const controller = new AbortController();
		setTimeout(() => controller.abort(), 100);
		const result = await runActProcess({
			args: [],
			cwd: dir,
			timeoutMs: 5_000,
			onLine: () => undefined,
			signal: controller.signal,
		});
		expect(result.aborted).toBe(true);
	});
});
