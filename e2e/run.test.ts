import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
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
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { LocalStore } from "../src/lib/local-store.ts";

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
	const runs = join(base, "repo", ".git/lapdog/attachments/run");
	const posts = join(base, "posts");
	writeFileSync(
		join(base, "gh"),
		'#!/bin/sh\ncase "$2" in */commits/*) [ "$GH_COMMIT_MISSING" != 1 ]; exit $?;; esac\necho "$*" >> "$POSTS"\n',
		{
			mode: 0o755,
		},
	);
	const options = {
		cwd,
		env: { ...process.env, PATH: `${base}:${process.env.PATH}`, POSTS: posts },
	};
	const cli = (...args: string[]) =>
		spawnSync(process.execPath, [bin, ...args], {
			...options,
			encoding: "utf8",
		});
	const store = new LocalStore({ gitDir: join(base, "repo", ".git") });
	onTestFinished(() => store.close());
	const record = async (id: string) => (await store.readRunByPrefix(id)).record;
	return { base, git, file, runs, posts, options, cli, record };
}

test("streams both channels, preserves argv and collects files", async () => {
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
	expect(await record(id)).toMatchObject({
		command: { cwd: "sub" },
		outcome: "passed",
		exitCode: 0,
	});
	const read = (name: string) => readFileSync(join(runs, id, name), "utf8");
	expect(read("report.txt")).toBe("first");
	expect(read("output.log")).toContain("--a b");
	expect(read("output.log")).toContain("oops");
	expect(existsSync(posts)).toBe(false);
});

test("reports failures, timeout and invalid arguments", async () => {
	const { cli, runs, record } = fixture();
	expect(cli("run", "--name", "bad/name", "--", "true").status).toBe(2);
	expect(cli("run", "--timeout", "0", "--", "true").status).toBe(2);
	expect(cli("run", "--", "sh", "-c", "exit 17").status).toBe(17);
	expect(
		cli("run", "--timeout", "0.1", "--", "sh", "-c", "sleep 30 & wait").status,
	).toBe(124);
	expect(await Promise.all(readdirSync(runs).map(record))).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ outcome: "failed", exitCode: 17 }),
			expect.objectContaining({ outcome: "timed-out", exitCode: null }),
		]),
	);
});

test("posts statuses and reruns from a dirty branch without disturbing it", async () => {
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
	const replay = cli(
		"run",
		"--commit",
		sha,
		"--name",
		"read",
		"--force",
		"--status",
	);
	expect(replay.status, replay.stderr).toBe(0);
	expect(replay.stdout).toBe("first");
	expect(replay.stderr).toContain(`matches ${id}: passed`);
	expect(await Promise.all(readdirSync(runs).map(record))).toContainEqual(
		expect.objectContaining({ commit: sha, name: "read" }),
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

test("rejects dirty HEAD, reuses a failure, and compares a forced replacement", () => {
	const { cli, runs, file } = fixture();
	const missing = cli("run", "--name", "example");
	expect(missing.status).toBe(2);
	expect(missing.stderr).toContain('no run "example"');
	expect(cli("run").stderr).toContain("--name is required");
	const removed = cli("rerun", "abc");
	expect(removed.status).toBe(2);
	expect(removed.stderr).toContain(
		"rerun was removed; use lapdog run --commit <sha> --name <name> --force",
	);
	const initial = cli("run", "--name", "example", "--", "sh", "-c", "exit 17");
	expect(initial.status, initial.stderr).toBe(17);
	const [id] = readdirSync(runs);
	const reused = cli("run", "--name", "example");
	expect(reused.status, reused.stderr).toBe(17);
	expect(reused.stderr).toContain(`reused ${id}`);
	expect(readdirSync(runs)).toEqual([id]);
	const replacement = cli("run", "--name", "example", "--force", "--", "true");
	expect(replacement.status, replacement.stderr).toBe(0);
	expect(replacement.stderr).toContain(
		`differs from ${id}: was failed, now passed`,
	);
	expect(cli("run", "--name", "example").status).toBe(0);
	writeFileSync(file, "dirty");
	for (const args of [[], ["--commit", "HEAD"]]) {
		const dirty = cli("run", ...args, "--name", "example");
		expect(dirty.status).toBe(2);
		expect(dirty.stderr).toContain("uncommitted changes");
	}
});

test("Ctrl-C writes no Record and removes the detached worktree", async () => {
	const { runs, options, posts, git } = fixture();
	const sha = git("rev-parse", "HEAD");
	git(
		"-c",
		"user.name=Test",
		"-c",
		"user.email=t@example.com",
		"commit",
		"--allow-empty",
		"-qm",
		"second",
	);
	const child = spawn(
		process.execPath,
		[
			bin,
			"run",
			"--commit",
			sha,
			"--status",
			"--",
			"sh",
			"-c",
			"echo ready; sleep 30",
		],
		options,
	);
	const closed = once(child, "close");
	await once(child.stdout, "data");
	child.kill("SIGINT");
	expect((await closed)[0]).toBe(130);
	expect(existsSync(runs)).toBe(false);
	expect(readFileSync(posts, "utf8")).toContain("state=error");
	expect(git("worktree", "list").split("\n")).toHaveLength(1);
});

test("uploads a fresh run when signed in, skips reused runs and --no-upload", async () => {
	const { base, cli, git, options } = fixture();
	const sha = git("rev-parse", "HEAD");
	// Stub gh so isPublic() sees a public repo.
	writeFileSync(
		join(base, "gh"),
		'#!/bin/sh\nif [ "$1" = api ]; then echo false; exit 0; fi\nexit 0\n',
		{ mode: 0o755 },
	);

	const requests: Array<{ method: string; url: string; body: string }> = [];
	let storedRun: Record<string, unknown> | undefined;
	const server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			const body = Buffer.concat(chunks).toString("utf8");
			const url = req.url ?? "";
			const method = req.method ?? "";
			requests.push({ method, url, body });
			const address = server.address() as AddressInfo;
			const origin = `http://127.0.0.1:${address.port}`;

			if (method === "GET" && url.startsWith(`/api/v1/commits/${sha}`)) {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(
					JSON.stringify({
						checks: [],
						notRun: [],
						runs: storedRun ? [storedRun] : [],
						screens: null,
					}),
				);
				return;
			}
			if (method === "POST" && url === "/api/v1/runs") {
				const parsed = JSON.parse(body);
				storedRun = {
					id: "e2e_run_1",
					localId: parsed.localId,
					name: parsed.name,
					argv: parsed.argv,
					cwd: parsed.cwd,
					state: parsed.state,
					description: parsed.description,
					outcome: parsed.outcome ?? "passed",
					exitCode: parsed.exitCode ?? 0,
					durationMs: parsed.durationMs ?? 1000,
					startedAt: parsed.startedAt,
					log: { status: "missing" },
				};
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(
					JSON.stringify({
						id: "e2e_run_1",
						url: `${origin}/workspace/ws-1/runs/e2e_run_1`,
						uploadUrl: `${origin}/blob/put/e2e_run_1`,
					}),
				);
				return;
			}
			if (method === "PUT" && url === "/blob/put/e2e_run_1") {
				res.writeHead(200);
				res.end();
				return;
			}
			if (method === "POST" && url === "/api/v1/runs/e2e_run_1/finalize") {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ missing: false }));
				return;
			}
			res.writeHead(404);
			res.end("not found");
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	onTestFinished(
		() => new Promise<void>((resolve) => server.close(() => resolve())),
	);
	const apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	const runWithApi = (...args: string[]) =>
		new Promise<{ status: number | null; stdout: string; stderr: string }>(
			(resolve) => {
				execFile(
					process.execPath,
					[bin, ...args],
					{
						...options,
						env: {
							...options.env,
							LAPDOG_API_URL: apiUrl,
							LAPDOG_TOKEN: "test-token",
						},
						encoding: "utf8",
					},
					(error, stdout, stderr) => {
						const code =
							error && "code" in error && typeof error.code === "number"
								? error.code
								: error
									? 1
									: 0;
						resolve({ status: code, stdout, stderr });
					},
				);
			},
		);

	const fresh = await runWithApi(
		"run",
		"--name",
		"migrate",
		"--",
		"sh",
		"-c",
		"echo migrated",
	);
	expect(fresh.status, fresh.stderr).toBe(0);
	expect(fresh.stdout).toContain(
		`uploaded log: ${apiUrl}/workspace/ws-1/runs/e2e_run_1`,
	);
	expect(requests.map((r) => `${r.method} ${r.url.split("?")[0]}`)).toEqual([
		`GET /api/v1/commits/${sha}`,
		"POST /api/v1/runs",
		"PUT /blob/put/e2e_run_1",
		"POST /api/v1/runs/e2e_run_1/finalize",
	]);
	expect(JSON.parse(requests[1].body)).toMatchObject({
		repo: "example/project",
		sha,
		name: "migrate",
		cwd: "sub",
		outcome: "passed",
		exitCode: 0,
	});
	expect(requests[2].body).toContain("migrated");

	// Reused run reads from cloud and sends no upload requests.
	const reused = await runWithApi("run", "--name", "migrate");
	expect(reused.status, reused.stderr).toBe(0);
	expect(reused.stderr).toContain("reused");
	expect(requests.map((r) => r.method)).toEqual([
		"GET",
		"POST",
		"PUT",
		"POST",
		"GET",
	]);

	// --no-upload sends no upload requests even on --force.
	const skipped = await runWithApi(
		"run",
		"--name",
		"migrate",
		"--force",
		"--no-upload",
	);
	expect(skipped.status, skipped.stderr).toBe(0);
	expect(requests.map((r) => r.method)).toEqual([
		"GET",
		"POST",
		"PUT",
		"POST",
		"GET",
		"GET",
	]);

	// Confirm unauthenticated CLI still works without touching the API.
	const unauth = cli("run", "--name", "local-only", "--", "true");
	expect(unauth.status, unauth.stderr).toBe(0);
	expect(requests).toHaveLength(6);
});

test("--status verifies the commit is on GitHub before recording", () => {
	const { cli, options, runs, posts } = fixture();
	Object.assign(options.env, { GH_COMMIT_MISSING: "1" });

	const result = cli("run", "--status", "--", "true");

	expect(result.status).toBe(1);
	expect(existsSync(posts)).toBe(false);
	expect(existsSync(runs)).toBe(false);
});
