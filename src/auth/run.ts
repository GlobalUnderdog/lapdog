import process from "node:process";
import type { Ports } from "../core/ports.js";
import {
	fetchSession,
	pollDeviceToken,
	requestDeviceCode,
} from "../lib/auth-client.js";
import { resolveApiUrl, resolveToken, saveToken } from "../lib/auth-store.js";

export interface AuthCommandOptions {
	apiUrl?: string;
}

function formatUser(user: {
	name?: string;
	email?: string;
	id: string;
}): string {
	if (user.name && user.email) return `${user.name} (${user.email})`;
	return user.email ?? user.name ?? user.id;
}

export async function runAuthLogin(
	options: AuthCommandOptions,
	ports: Ports,
): Promise<void> {
	const apiUrl = resolveApiUrl(options.apiUrl);

	try {
		const device = await requestDeviceCode(apiUrl);
		const url = device.verification_uri_complete ?? device.verification_uri;

		console.log(`Open this URL in your browser to sign in:\n  ${url}`);
		console.log(`User code: ${device.user_code}`);
		console.log("Waiting for authorization...");

		const { accessToken } = await pollDeviceToken({
			apiUrl,
			deviceCode: device.device_code,
			now: () => ports.now().getTime(),
			intervalSeconds: device.interval,
			expiresInSeconds: device.expires_in,
		});

		await saveToken(apiUrl, accessToken);

		const session = await fetchSession(apiUrl, accessToken).catch(() => null);
		if (session) {
			console.log(`Authenticated as ${formatUser(session.user)}.`);
		} else {
			console.log("Authenticated.");
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}

export async function runAuthStatus(
	options: AuthCommandOptions,
	_ports: Ports,
): Promise<void> {
	const apiUrl = resolveApiUrl(options.apiUrl);

	try {
		const resolved = await resolveToken(apiUrl);
		if (!resolved) {
			console.log("Not authenticated. Run `lapdog auth login` to sign in.");
			process.exitCode = 1;
			return;
		}

		const session = await fetchSession(apiUrl, resolved.token);
		if (!session) {
			console.log(
				"Not authenticated (stored token is invalid or expired). Run `lapdog auth login` to sign in again.",
			);
			process.exitCode = 1;
			return;
		}

		const sourceLabel = resolved.source === "env" ? " via LAPDOG_TOKEN" : "";
		console.log(
			`Authenticated as ${formatUser(session.user)} (${apiUrl}${sourceLabel}).`,
		);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}
