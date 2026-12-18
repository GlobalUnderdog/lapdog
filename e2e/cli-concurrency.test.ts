import { spawn } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import dedent from "dedent";
import { describe, expect, test } from "vitest";
import { makeRepo, runChecks, sleep, spawnChecks } from "./cli-helpers.ts";

describe("lapdog CLI contract: jobs and locking", () => {
	test("runs checks in parallel by default, serializes with jobs 1, and preserves output order", {
		timeout: 15000,
	}, async () => {
		const config = dedent(`
			checks:
			  - name: slow
			    command: "sleep 1"
			  - name: fast
			    command: "sleep 1"
		`);
		const parallel = await makeRepo(config);
		let started = Date.now();
		let result = runChecks(parallel);
		const parallelElapsed = Date.now() - started;
		expect(result.status).toBe(0);
		expect(result.stdout.indexOf("slow")).toBeLessThan(
			result.stdout.indexOf("fast"),
		);
		expect(result.stdout).toContain("slow  ");
		expect(result.stderr).toContain("pushing…");
		expect(result.stderr).toContain("running slow…");
		expect(result.stderr).toContain("pushed feature/login to origin (");
		// Parallel must beat serial by a wide margin; absolute bound is loose
		// because loaded machines add ~1s of spawn overhead.
		expect(parallelElapsed).toBeLessThan(3000);
		const upToDate = runChecks(parallel, []);
		expect(upToDate.status).toBe(0);
		expect(upToDate.stderr).toContain(
			"feature/login already up to date on origin (",
		);
		const serial = await makeRepo(config);
		started = Date.now();
		result = runChecks(serial, ["-j", "1"]);
		expect(result.status).toBe(0);
		expect(Date.now() - started).toBeGreaterThanOrEqual(1800);
	});

	test("the config's jobs default caps concurrency and --jobs overrides it", {
		timeout: 20000,
	}, async () => {
		const config = dedent(`
			jobs: 1
			checks:
			  - name: slow
			    command: "echo slow-start >> $TRACE; sleep 1; echo slow-end >> $TRACE"
			  - name: fast
			    command: "echo fast-start >> $TRACE; sleep 1; echo fast-end >> $TRACE"
		`);
		const repo = await makeRepo(config);
		const trace = join(
			await mkdtemp(join(tmpdir(), "lapdog-jobs-")),
			"trace.log",
		);
		let result = runChecks(repo, [], { TRACE: trace });
		expect(result.status).toBe(0);
		// jobs: 1: each Check finishes before the next starts.
		let lines = (await readFile(trace, "utf8")).split("\n").filter(Boolean);
		expect(lines).toEqual(["slow-start", "slow-end", "fast-start", "fast-end"]);
		result = runChecks(repo, ["--jobs", "2", "--force"], { TRACE: trace });
		expect(result.status).toBe(0);
		// --jobs 2 overrides the config: fast starts before slow ends.
		lines = (await readFile(trace, "utf8"))
			.split("\n")
			.filter(Boolean)
			.slice(4);
		expect(lines.indexOf("fast-start")).toBeLessThan(lines.indexOf("slow-end"));
	});

	test("validates the jobs field in lapdog.yml", async () => {
		const zero = await makeRepo(
			"jobs: 0\nchecks:\n  - name: unit\n    command: echo ok\n",
		);
		let result = runChecks(zero);
		expect(result.status).toBe(1);
		expect(result.stderr.trim()).toBe(
			"error: lapdog.yml is invalid\njobs: jobs must be a positive whole number of Checks at once, e.g. jobs: 3",
		);
		const fractional = await makeRepo(
			"jobs: 2.5\nchecks:\n  - name: unit\n    command: echo ok\n",
		);
		result = runChecks(fractional);
		expect(result.status).toBe(1);
		expect(result.stderr.trim()).toBe(
			"error: lapdog.yml is invalid\njobs: jobs must be a positive whole number of Checks at once, e.g. jobs: 3",
		);
		const typo = await makeRepo(
			"jobss: 1\nchecks:\n  - name: unit\n    command: echo ok\n",
		);
		result = runChecks(typo);
		expect(result.status).toBe(1);
		expect(result.stderr.trim()).toBe(
			'error: lapdog.yml is invalid\nunknown field "jobss"; remove it, or use timeout, jobs, or checks',
		);
	});

	test("a Run waits its turn on the lock, then runs", {
		timeout: 30000,
	}, async () => {
		const config =
			'checks:\n  - name: slow\n    command: "echo start >> $TRACE; sleep 1; echo end >> $TRACE"\n';
		const first = await makeRepo(config);
		const second = await makeRepo(config);
		const dir = await mkdtemp(join(tmpdir(), "lapdog-lock-"));
		const lock = join(dir, "shared.lock");
		const trace = join(dir, "trace.log");
		// A holder that is not one of the two Runs, so both Runs see a held
		// lock and print the waiting line; it releases on its own.
		spawn("sh", ["-c", `flock "${lock}" sleep 1`], { stdio: "ignore" });
		const a = spawnChecks(first, [], { LAPDOG_LOCK: lock, TRACE: trace });
		const b = spawnChecks(second, [], { LAPDOG_LOCK: lock, TRACE: trace });
		const [codeA, codeB] = await Promise.all([a.exited, b.exited]);
		expect(codeA).toBe(0);
		expect(codeB).toBe(0);
		// Serialized: one full Run before the next starts, no overlap.
		expect((await readFile(trace, "utf8")).split("\n").filter(Boolean)).toEqual(
			["start", "end", "start", "end"],
		);
		for (const run of [a, b]) {
			expect(run.output()).toMatch(
				/Your Run is queued[^\n]*\nRun started after queueing for \d+\.\d+s\./,
			);
		}
	});

	test("--lock overrides LAPDOG_LOCK and --no-lock skips the wait", {
		timeout: 30000,
	}, async () => {
		const repo = await makeRepo();
		const dir = await mkdtemp(join(tmpdir(), "lapdog-lockflag-"));
		const held = join(dir, "held.lock");
		const other = join(dir, "other.lock");
		const sleeper = spawn("sh", ["-c", `flock "${held}" sleep 9`], {
			stdio: "ignore",
		});
		await sleep(300);
		let started = Date.now();
		let result = runChecks(repo, ["--lock", other]);
		expect(result.status).toBe(0);
		expect(Date.now() - started).toBeLessThan(6000);
		expect(result.stderr).not.toContain("Another lapdog Run holds");
		started = Date.now();
		result = runChecks(repo, ["--no-lock"]);
		expect(result.status).toBe(0);
		expect(Date.now() - started).toBeLessThan(6000);
		expect(result.stderr).not.toContain("Another lapdog Run holds");
		// Without either flag the Run waits out the hold.
		started = Date.now();
		result = runChecks(repo, [], { LAPDOG_LOCK: held });
		expect(result.status).toBe(0);
		expect(Date.now() - started).toBeGreaterThanOrEqual(1000);
		expect(result.stderr).toContain("Another lapdog Run holds");
		sleeper.kill("SIGKILL");
	});

	test("runs unlocked when no flock is on PATH", async () => {
		const repo = await makeRepo();
		const result = runChecks(repo, [], { PATH: repo.fakeBin });
		expect(result.status).toBe(1);
		expect(result.stderr).not.toContain("Another lapdog Run holds");
		expect(result.stderr).toContain("spawn git ENOENT");
	});
});
