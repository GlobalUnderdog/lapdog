import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	fetchSession,
	LAPDOG_CLI_CLIENT_ID,
	pollDeviceToken,
	requestDeviceCode,
} from "./auth-client.js";
import {
	DEFAULT_API_URL,
	resolveApiUrl,
	resolveToken,
	saveToken,
} from "./auth-store.js";

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

describe("auth store", () => {
	const tempDirs: string[] = [];

	afterEach(async () => {
		for (const dir of tempDirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("resolves api url from flag, env, or default and strips trailing slashes", () => {
		expect(resolveApiUrl("http://localhost:3000///", {})).toBe(
			"http://localhost:3000",
		);
		expect(
			resolveApiUrl(undefined, { LAPDOG_API_URL: "http://localhost:3001/" }),
		).toBe("http://localhost:3001");
		expect(resolveApiUrl(undefined, {})).toBe(DEFAULT_API_URL);
	});

	it("persists tokens per API URL with 0600 permissions and honours LAPDOG_TOKEN", async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), "lapdog-auth-"));
		tempDirs.push(dir);
		const filePath = path.join(dir, "auth.json");

		expect(
			await resolveToken("http://localhost:3000", {}, filePath),
		).toBeNull();

		await saveToken("http://localhost:3000/", "tok-local", filePath);
		const fileStat = await stat(filePath);
		expect(fileStat.mode & 0o777).toBe(0o600);

		expect(await resolveToken("http://localhost:3000", {}, filePath)).toEqual({
			token: "tok-local",
			source: "store",
		});
		expect(
			await resolveToken("https://app.lapdog.globalunderdog.com", {}, filePath),
		).toBeNull();
		expect(
			await resolveToken(
				"http://localhost:3000",
				{ LAPDOG_TOKEN: "tok-env" },
				filePath,
			),
		).toEqual({
			token: "tok-env",
			source: "env",
		});
	});
});

describe("auth client", () => {
	it("requests a device code with the lapdog-cli client_id", async () => {
		let seenUrl = "";
		let seenBody: unknown = null;
		const userCode = "ABCD1234";
		const verificationUri = "http://localhost:3000/device";

		const result = await requestDeviceCode(
			"http://localhost:3000/",
			(input, init) => {
				seenUrl = String(input);
				seenBody = JSON.parse(String(init?.body));
				return Promise.resolve(
					jsonResponse({
						device_code: "dev-123",
						user_code: userCode,
						verification_uri: verificationUri,
						verification_uri_complete: `${verificationUri}?user_code=${userCode}`,
						expires_in: 600,
						interval: 5,
					}),
				);
			},
		);

		expect(seenUrl).toBe("http://localhost:3000/api/auth/device/code");
		expect(seenBody).toEqual({ client_id: LAPDOG_CLI_CLIENT_ID });
		expect(result.user_code).toBe(userCode);
	});

	it("polls through authorization_pending and slow_down until access_token arrives", async () => {
		const responses = [
			jsonResponse({ error: "authorization_pending" }, 400),
			jsonResponse({ error: "slow_down" }, 400),
			jsonResponse({ access_token: "session-token-xyz", token_type: "Bearer" }),
		];
		const delays: number[] = [];

		const result = await pollDeviceToken({
			apiUrl: "http://localhost:3000",
			deviceCode: "dev-123",
			intervalSeconds: 2,
			expiresInSeconds: 60,
			fetchImpl: () =>
				Promise.resolve(responses.shift() ?? jsonResponse({}, 500)),
			sleep: (ms) => {
				delays.push(ms);
				return Promise.resolve();
			},
		});

		expect(result).toEqual({ accessToken: "session-token-xyz" });
		expect(delays).toEqual([2000, 2000, 7000]);
	});

	it("fails cleanly on access_denied", async () => {
		await expect(
			pollDeviceToken({
				apiUrl: "http://localhost:3000",
				deviceCode: "dev-123",
				intervalSeconds: 1,
				expiresInSeconds: 60,
				fetchImpl: () =>
					Promise.resolve(jsonResponse({ error: "access_denied" }, 400)),
				sleep: () => Promise.resolve(),
			}),
		).rejects.toThrow("Authorization was denied.");
	});

	it("fetches session with Bearer token and handles 401 as null", async () => {
		let authHeader = "";
		const session = await fetchSession(
			"http://localhost:3000",
			"tok-123",
			(_input, init) => {
				authHeader = new Headers(init?.headers).get("Authorization") ?? "";
				return Promise.resolve(
					jsonResponse({
						session: { id: "s1" },
						user: { id: "u1", name: "Octo", email: "octo@example.com" },
					}),
				);
			},
		);
		expect(authHeader).toBe("Bearer tok-123");
		expect(session?.user.email).toBe("octo@example.com");

		const unauth = await fetchSession("http://localhost:3000", "bad-tok", () =>
			Promise.resolve(jsonResponse(null, 401)),
		);
		expect(unauth).toBeNull();
	});
});
