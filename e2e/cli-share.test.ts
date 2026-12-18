import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, test } from "vitest";
import { BIN, git, makeRepo } from "./cli-helpers.ts";

describe("lapdog CLI contract: share and cloud uploads", () => {
	test("uploads logs automatically or through share, keeping temporary credentials private", async () => {
		const repo = await makeRepo(
			'checks:\n  - name: lint\n    command: "echo lint-output"\n  - name: unit\n    command: "echo unit-output"\n',
		);
		// Give origin a GitHub-style slug while still pushing to the local bare repo.
		git(
			[
				"config",
				`url.${repo.remote}.insteadOf`,
				"https://github.com/acme/web.git",
			],
			repo.dir,
		);
		git(
			["remote", "set-url", "origin", "https://github.com/acme/web.git"],
			repo.dir,
		);

		let createBody: unknown = null;
		let createAuth: string | undefined;
		let finalizeCalled = false;
		const putBodies = new Map<string, string>();
		const putAuthHeaders = new Map<string, string | undefined>();
		let writes = 0;
		let commitReads = 0;
		let anonymousRequests = 0;
		let anonymousAuth: string | undefined;

		const server = createServer((req, res) => {
			if (req.method !== "GET") writes++;
			const chunks: Buffer[] = [];
			req.on("data", (chunk: Buffer) => chunks.push(chunk));
			req.on("end", () => {
				const body = Buffer.concat(chunks).toString("utf8");
				const url = req.url ?? "";
				const port = (server.address() as AddressInfo).port;
				const baseUrl = `http://127.0.0.1:${port}`;
				if (
					req.method === "GET" &&
					url.startsWith(`/api/v1/commits/${repo.sha}`)
				) {
					commitReads++;
					const checks =
						commitReads === 1
							? []
							: ["lint", "unit"].map((name) => ({
									name,
									outcome: { status: "passed", durationMs: 8000 },
									createdAt: "2026-12-01T00:00:00.000Z",
									uploader: "sam",
									log: { status: "missing" },
								}));
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(
						JSON.stringify({ checks, notRun: [], runs: [], screens: null }),
					);
					return;
				}
				if (url === "/api/v1/shares/temporary") {
					anonymousRequests++;
					anonymousAuth = req.headers.authorization;
					res.setHeader("Content-Type", "application/json");
					res.end(
						JSON.stringify({
							id: "45fc03eb-21b0-42d0-9fc5-d9be8847c871",
							url: `${baseUrl}/r/view`,
							claimUrl: `${baseUrl}/claim/keep`,
							access: "link",
							expiresAt: "2026-12-18T00:00:00Z",
							uploadKey: "lpd_temporary",
							uploadKeyExpiresAt: "2026-12-15T01:00:00Z",
						}),
					);
					return;
				}
				if (url === "/api/v1/shares") {
					res.writeHead(401, { "Content-Type": "application/json" });
					res.end(
						JSON.stringify({ code: "UNAUTHENTICATED", message: "Expired" }),
					);
					return;
				}
				if (req.method === "POST" && url === "/api/v1/checks") {
					createAuth = req.headers.authorization;
					createBody = JSON.parse(body);
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(
						JSON.stringify({
							id: "run_e2e_1",
							url: `${baseUrl}/checks/run_e2e_1`,
							uploads: [
								{
									attachmentKey: "lint",
									uploadUrl: `${baseUrl}/blob/lint.log`,
								},
								{
									attachmentKey: "unit",
									uploadUrl: `${baseUrl}/blob/unit.log`,
								},
							],
						}),
					);
					return;
				}
				if (req.method === "PUT" && url.startsWith("/blob/")) {
					const name = url.replace("/blob/", "");
					putBodies.set(name, body);
					putAuthHeaders.set(name, req.headers.authorization);
					res.writeHead(200);
					res.end();
					return;
				}
				if (
					req.method === "POST" &&
					url === "/api/v1/checks/run_e2e_1/finalize"
				) {
					finalizeCalled = true;
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ missing: [] }));
					return;
				}
				res.writeHead(404);
				res.end();
			});
		});

		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", resolve),
		);
		const port = (server.address() as AddressInfo).port;
		const apiUrl = `http://127.0.0.1:${port}`;

		const runAsync = (args: string[], env: NodeJS.ProcessEnv) =>
			new Promise<{ status: number | null; stdout: string; stderr: string }>(
				(resolve, reject) => {
					const child = spawn(process.execPath, [BIN, ...args], {
						cwd: repo.dir,
						env: {
							...process.env,
							PATH: `${repo.fakeBin}:${process.env.PATH}`,
							LAPDOG_LOCK: repo.lock,
							...env,
						},
					});
					let stdout = "";
					let stderr = "";
					child.stdout.on("data", (d: Buffer) => {
						stdout += d.toString("utf8");
					});
					child.stderr.on("data", (d: Buffer) => {
						stderr += d.toString("utf8");
					});
					child.on("error", reject);
					child.on("close", (status) => resolve({ status, stdout, stderr }));
				},
			);

		try {
			const res = await runAsync(["checks"], {
				LAPDOG_API_URL: apiUrl,
				LAPDOG_TOKEN: "e2e_test_token",
			});
			expect(res.status).toBe(0);
			expect(res.stdout).toContain(
				`uploaded 2 logs: ${apiUrl}/checks/run_e2e_1`,
			);
			expect(createAuth).toBe("Bearer e2e_test_token");
			expect(createBody).toMatchObject({
				repo: "acme/web",
				sha: repo.sha,
				branch: "feature/login",
			});
			expect(putBodies.get("lint.log")).toContain("lint-output");
			expect(putBodies.get("unit.log")).toContain("unit-output");
			expect(putAuthHeaders.get("lint.log")).toBeUndefined();
			expect(putAuthHeaders.get("unit.log")).toBeUndefined();
			expect(finalizeCalled).toBe(true);

			const beforeCount = writes;
			const reused = await runAsync(["checks"], {
				LAPDOG_API_URL: apiUrl,
				LAPDOG_TOKEN: "e2e_test_token",
			});
			expect(reused.status, reused.stderr).toBe(0);
			expect(reused.stdout).toMatch(/lint +passed +8s +reused, .* by sam/);
			// --no-upload still plans from the signed-in Store.
			const noUploadRes = await runAsync(["checks", "--force", "--no-upload"], {
				LAPDOG_API_URL: apiUrl,
				LAPDOG_TOKEN: "e2e_test_token",
			});
			expect(noUploadRes.status).toBe(0);
			expect(writes).toBe(beforeCount);
			expect(commitReads).toBe(3);
			expect(noUploadRes.stdout).not.toContain("uploaded ");
			const env = {
				LAPDOG_API_URL: apiUrl,
				LAPDOG_TOKEN: "",
				XDG_CONFIG_HOME: repo.dir,
			};
			const shared = await runAsync(
				["share", "--commit", repo.sha.slice(0, 7), "--json"],
				env,
			);
			expect(shared.status).toBe(0);
			expect(anonymousAuth).toBeUndefined();
			expect(createAuth).toBe("Bearer lpd_temporary");
			expect(shared.stdout + shared.stderr).not.toContain("lpd_temporary");
			expect(JSON.parse(shared.stdout)).toMatchObject({
				commit: repo.sha,
				url: `${apiUrl}/r/view`,
				claimUrl: `${apiUrl}/claim/keep`,
				uploaded: { checks: ["lint", "unit"], screens: false },
			});
			const expired = await runAsync(["share"], {
				...env,
				LAPDOG_TOKEN: "expired",
			});
			expect(expired.status).toBe(1);
			expect(expired.stderr).toContain("login expired");
			expect(anonymousRequests).toBe(1);
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});

	test("signed-in share prints reuse hint, passes --force, and keeps reused links on upload failure", async () => {
		const repo = await makeRepo(
			'checks:\n  - name: lint\n    command: "echo lint-output"\n',
		);
		git(
			[
				"config",
				`url.${repo.remote}.insteadOf`,
				"https://github.com/acme/web.git",
			],
			repo.dir,
		);
		git(
			["remote", "set-url", "origin", "https://github.com/acme/web.git"],
			repo.dir,
		);

		const shareBodies: Array<Record<string, unknown>> = [];
		const revokedIds: string[] = [];
		let failUploads = false;
		let nextReused = true;
		let nextAccess: "link" | "github-read" = "github-read";
		let nextExpiresAt: string | null = new Date(
			Date.now() + 12 * 86400000,
		).toISOString();

		const server = createServer((req, res) => {
			const chunks: Buffer[] = [];
			req.on("data", (chunk: Buffer) => chunks.push(chunk));
			req.on("end", () => {
				const body = Buffer.concat(chunks).toString("utf8");
				const url = req.url ?? "";
				const port = (server.address() as AddressInfo).port;
				const baseUrl = `http://127.0.0.1:${port}`;

				if (req.method === "POST" && url === "/api/v1/shares") {
					shareBodies.push(JSON.parse(body) as Record<string, unknown>);
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(
						JSON.stringify({
							id: "45fc03eb-21b0-42d0-9fc5-d9be8847c871",
							url: `${baseUrl}/r/Pf7`,
							access: nextAccess,
							expiresAt: nextExpiresAt,
							reused: nextReused,
							present: {
								checks: failUploads
									? []
									: [
											{
												name: "lint",
												runId: "run_1",
												state: "success",
												description: "ok",
											},
										],
								runs: [],
								screens: null,
							},
						}),
					);
					return;
				}
				const revokeMatch = url.match(/^\/api\/v1\/shares\/([^/]+)\/revoke$/);
				if (req.method === "POST" && revokeMatch) {
					revokedIds.push(revokeMatch[1]);
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ revokedAt: new Date().toISOString() }));
					return;
				}
				if (req.method === "POST" && url === "/api/v1/checks") {
					res.writeHead(500, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ message: "upload boom" }));
					return;
				}
				res.writeHead(404);
				res.end();
			});
		});

		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", resolve),
		);
		const port = (server.address() as AddressInfo).port;
		const apiUrl = `http://127.0.0.1:${port}`;
		const env = {
			LAPDOG_API_URL: apiUrl,
			LAPDOG_TOKEN: "e2e_user_token",
			XDG_CONFIG_HOME: repo.dir,
		};

		const runAsync = (args: string[]) =>
			new Promise<{ status: number | null; stdout: string; stderr: string }>(
				(resolve, reject) => {
					const child = spawn(process.execPath, [BIN, ...args], {
						cwd: repo.dir,
						env: {
							...process.env,
							PATH: `${repo.fakeBin}:${process.env.PATH}`,
							LAPDOG_LOCK: repo.lock,
							...env,
						},
					});
					let stdout = "";
					let stderr = "";
					child.stdout.on("data", (d: Buffer) => {
						stdout += d.toString("utf8");
					});
					child.stderr.on("data", (d: Buffer) => {
						stderr += d.toString("utf8");
					});
					child.on("error", reject);
					child.on("close", (status) => resolve({ status, stdout, stderr }));
				},
			);

		try {
			const checked = await runAsync(["checks", "--no-upload"]);
			expect(checked.status).toBe(0);

			const reusedExpiry = await runAsync(["share"]);
			expect(reusedExpiry.status).toBe(0);
			expect(shareBodies[0]).toEqual({ repo: "acme/web", commit: repo.sha });
			expect(reusedExpiry.stdout).toContain(
				`shared the latest results for ${repo.sha.slice(0, 7)} (existing link): ${apiUrl}/r/Pf7`,
			);
			expect(reusedExpiry.stdout).toContain(
				"only people who can read acme/web on GitHub, after signing in can open it until",
			);
			expect(reusedExpiry.stdout).toContain(
				"12 days left); --force creates a new link",
			);

			nextAccess = "link";
			nextExpiresAt = null;
			const reusedNever = await runAsync(["share"]);
			expect(reusedNever.status).toBe(0);
			expect(reusedNever.stdout).toContain(
				"anyone with the link can open it (never expires); --force creates a new link",
			);

			nextReused = false;
			const forced = await runAsync(["share", "--force", "--json"]);
			expect(forced.status).toBe(0);
			expect(shareBodies[2]).toEqual({
				repo: "acme/web",
				commit: repo.sha,
				force: true,
			});
			expect(JSON.parse(forced.stdout)).toMatchObject({
				url: `${apiUrl}/r/Pf7`,
				reused: false,
			});

			failUploads = true;
			nextReused = true;
			const failedReuse = await runAsync(["share"]);
			expect(failedReuse.status).toBe(1);
			expect(revokedIds).toEqual([]);
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});
});
