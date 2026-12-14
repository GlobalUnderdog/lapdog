import { z } from "zod";
import { normalizeApiUrl } from "./auth-store.js";

export const LAPDOG_CLI_CLIENT_ID = "lapdog-cli";
const DEVICE_CODE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";

const deviceCodeResponseSchema = z.object({
	device_code: z.string().min(1),
	user_code: z.string().min(1),
	verification_uri: z.string().min(1),
	verification_uri_complete: z.string().min(1).optional(),
	expires_in: z.number().positive(),
	interval: z.number().positive().default(5),
});

export type DeviceCodeResponse = z.infer<typeof deviceCodeResponseSchema>;

const deviceTokenSuccessSchema = z.object({
	access_token: z.string().min(1),
	token_type: z.string().optional(),
	expires_in: z.number().optional(),
	scope: z.string().optional(),
});

const oauthErrorSchema = z.object({
	error: z.string(),
	error_description: z.string().optional(),
});

const sessionResponseSchema = z
	.object({
		session: z.object({
			id: z.string(),
			expiresAt: z.string().optional(),
		}),
		user: z.object({
			id: z.string(),
			name: z.string().optional(),
			email: z.string().optional(),
		}),
	})
	.nullable();

export type SessionInfo = NonNullable<z.infer<typeof sessionResponseSchema>>;

export type FetchLike = typeof fetch;

function defaultSleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function parseJsonSafe(response: Response): Promise<unknown> {
	const text = await response.text();
	if (!text) return null;
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

export async function requestDeviceCode(
	apiUrl: string,
	fetchImpl: FetchLike = fetch,
): Promise<DeviceCodeResponse> {
	const base = normalizeApiUrl(apiUrl);
	const response = await fetchImpl(`${base}/api/auth/device/code`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json",
		},
		body: JSON.stringify({ client_id: LAPDOG_CLI_CLIENT_ID }),
	});

	const body = await parseJsonSafe(response);
	if (!response.ok) {
		const err = oauthErrorSchema.safeParse(body);
		const detail = err.success
			? (err.data.error_description ?? err.data.error)
			: `HTTP ${response.status}`;
		throw new Error(`Failed to start device login: ${detail}`);
	}

	return deviceCodeResponseSchema.parse(body);
}

export interface PollDeviceTokenOptions {
	apiUrl: string;
	deviceCode: string;
	intervalSeconds: number;
	expiresInSeconds: number;
	fetchImpl?: FetchLike;
	sleep?: (ms: number) => Promise<void>;
	now?: () => number;
}

export async function pollDeviceToken({
	apiUrl,
	deviceCode,
	intervalSeconds,
	expiresInSeconds,
	fetchImpl = fetch,
	sleep = defaultSleep,
	now = Date.now,
}: PollDeviceTokenOptions): Promise<{ accessToken: string }> {
	const base = normalizeApiUrl(apiUrl);
	const deadline = now() + expiresInSeconds * 1000;
	let pollIntervalMs = Math.max(1, intervalSeconds) * 1000;

	while (now() < deadline) {
		await sleep(pollIntervalMs);

		const response = await fetchImpl(`${base}/api/auth/device/token`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Accept: "application/json",
			},
			body: JSON.stringify({
				grant_type: DEVICE_CODE_GRANT_TYPE,
				device_code: deviceCode,
				client_id: LAPDOG_CLI_CLIENT_ID,
			}),
		});

		const body = await parseJsonSafe(response);
		if (response.ok) {
			const parsed = deviceTokenSuccessSchema.parse(body);
			return { accessToken: parsed.access_token };
		}

		const err = oauthErrorSchema.safeParse(body);
		const code = err.success ? err.data.error : undefined;

		if (code === "authorization_pending") {
			continue;
		}
		if (code === "slow_down") {
			pollIntervalMs += 5000;
			continue;
		}
		if (code === "access_denied") {
			throw new Error("Authorization was denied.");
		}
		if (code === "expired_token") {
			throw new Error("Device code expired. Run `lapdog auth login` again.");
		}

		const detail = err.success
			? (err.data.error_description ?? err.data.error)
			: `HTTP ${response.status}`;
		throw new Error(`Device authorization failed: ${detail}`);
	}

	throw new Error("Device code expired. Run `lapdog auth login` again.");
}

export async function fetchSession(
	apiUrl: string,
	token: string,
	fetchImpl: FetchLike = fetch,
): Promise<SessionInfo | null> {
	const base = normalizeApiUrl(apiUrl);
	const response = await fetchImpl(`${base}/api/auth/get-session`, {
		method: "GET",
		headers: {
			Authorization: `Bearer ${token}`,
			Accept: "application/json",
		},
	});

	if (response.status === 401 || response.status === 403) {
		return null;
	}

	const body = await parseJsonSafe(response);
	if (!response.ok) {
		throw new Error(`Failed to check auth status (HTTP ${response.status}).`);
	}

	return sessionResponseSchema.parse(body);
}
