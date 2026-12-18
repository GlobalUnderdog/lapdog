import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
	deadPid,
	lastPidIn,
	makeRepo,
	readIfPresent,
	sleep,
	spawnChecks,
	waitUntil,
} from "./cli-helpers.ts";

describe("lapdog CLI contract: shutdown bounds", () => {
	test("a second signal during a blocked shutdown post force-exits 130 without duplicate posts or gh leftovers", {
		timeout: 30000,
	}, async () => {
		const repo = await makeRepo(
			'checks:\n  - name: only\n    command: "echo $$ > $READY/only.pid; sleep 9871"\n',
		);
		const dir = await mkdtemp(join(tmpdir(), "lapdog-sig-"));
		const ready = join(dir, "ready");
		await mkdir(ready);
		const postLog = join(dir, "posts.log");
		const applyLog = join(dir, "applies.log");
		const delayPids = join(dir, "delayed-pids");
		const runner = spawnChecks(repo, [], {
			READY: ready,
			GH_POST_LOG: postLog,
			GH_APPLY_LOG: applyLog,
			GH_ERROR_DELAY: "10",
			GH_DELAY_PIDS: delayPids,
		});
		try {
			await waitUntil(async () => existsSync(join(ready, "only.pid")));
			// First signal: the shutdown starts but blocks inside the error post.
			runner.child.kill("SIGINT");
			await waitUntil(async () =>
				(await readIfPresent(postLog)).includes("state=error"),
			);
			// The blocked fake gh has a delay child by now (the sleep backing the
			// error post), recorded by pid.
			await waitUntil(async () => (await lastPidIn(delayPids)) !== undefined);
			const signaled = Date.now();
			runner.child.kill("SIGINT");
			expect(await runner.exited).toBe(130);
			expect(Date.now() - signaled).toBeLessThan(2000);
			const posts = await readFile(postLog, "utf8");
			expect(posts.match(/state=error/g)).toHaveLength(1);
			// The in-flight gh died with the Runner: no fake gh process survives
			// the force-exit (its script lives under the run's fakeBin path)…
			await sleep(200);
			const processes = spawnSync("ps", ["-eo", "args"], {
				encoding: "utf8",
			});
			expect(processes.stdout).not.toContain(repo.fakeBin);
			// …and its delay child is gone too, not just the tracked shell.
			const delayPid = await lastPidIn(delayPids);
			if (delayPid !== undefined) expect(deadPid(delayPid)).toBe(true);
			// …and the killed post never applies after the exit.
			await sleep(11000);
			const applies = await readIfPresent(applyLog);
			expect(applies).not.toContain("state=error");
		} finally {
			const pgid = Number(await readIfPresent(join(ready, "only.pid")));
			if (Number.isInteger(pgid) && pgid > 0) {
				try {
					process.kill(-pgid, "SIGKILL");
				} catch {
					/* already dead */
				}
			}
			runner.child.kill("SIGKILL");
		}
	});

	test("shutdown posts share one global bound, not one timeout per post", {
		timeout: 60000,
	}, async () => {
		const config =
			'checks:\n  - name: a\n    command: "echo $$ > $READY/a.pid; sleep 9871"\n  - name: b\n    command: "echo $$ > $READY/b.pid; sleep 9871"\n  - name: c\n    command: "echo $$ > $READY/c.pid; sleep 9871"\n';
		const repo = await makeRepo(config);
		const dir = await mkdtemp(join(tmpdir(), "lapdog-sig-"));
		const ready = join(dir, "ready");
		await mkdir(ready);
		const postLog = join(dir, "posts.log");
		// Every error post blocks for 30s, far past the shutdown budget: with a
		// per-post bound the Run would spend 3× the budget before exiting.
		const runner = spawnChecks(repo, [], {
			READY: ready,
			GH_POST_LOG: postLog,
			GH_ERROR_DELAY: "30",
		});
		const pgidOf = async (name: string): Promise<number | undefined> => {
			const pid = Number(await readIfPresent(join(ready, `${name}.pid`)));
			return Number.isInteger(pid) && pid > 0 ? pid : undefined;
		};
		try {
			await waitUntil(
				async () =>
					(await pgidOf("a")) !== undefined &&
					(await pgidOf("b")) !== undefined &&
					(await pgidOf("c")) !== undefined,
			);
			const signaled = Date.now();
			runner.child.kill("SIGTERM");
			expect(await runner.exited).toBe(130);
			// One ~10s budget for the whole shutdown, not 10s per blocked post.
			expect(Date.now() - signaled).toBeLessThan(14000);
			const posts = await readFile(postLog, "utf8");
			expect(posts).toContain(
				"-f state=error -f context=lapdog/a -f description=interrupted",
			);
			// The budget ran out mid-shutdown: the later posts were skipped.
			expect(posts.match(/state=error/g)).toHaveLength(1);
		} finally {
			for (const name of ["a", "b"]) {
				const pgid = await pgidOf(name);
				if (pgid === undefined) continue;
				try {
					process.kill(-pgid, "SIGKILL");
				} catch {
					/* already dead */
				}
			}
			runner.child.kill("SIGKILL");
		}
	});
});
