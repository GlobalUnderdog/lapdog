import type { CommandPorts } from "../lib/ports.js";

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
	ports: CommandPorts,
) {
	const { auth, print, signal } = ports;
	const apiUrl = auth.resolveApiUrl(options.apiUrl);
	const fetchImpl: typeof fetch = (input, init) =>
		auth.fetch(input, { ...init, signal });
	const device = await auth.requestDeviceCode(apiUrl, fetchImpl);
	const url = device.verification_uri_complete ?? device.verification_uri;

	print(`Open this URL in your browser to sign in:\n  ${url}`);
	print(`User code: ${device.user_code}`);
	print("Waiting for authorization...");

	const { accessToken } = await auth.pollDeviceToken({
		apiUrl,
		deviceCode: device.device_code,
		now: () => ports.now().getTime(),
		intervalSeconds: device.interval,
		expiresInSeconds: device.expires_in,
		fetchImpl,
		sleep: (ms) => auth.sleep(ms, signal),
	});

	signal.throwIfAborted();
	await auth.saveToken(apiUrl, accessToken);

	const session = await auth
		.fetchSession(apiUrl, accessToken, fetchImpl)
		.catch(() => null);
	signal.throwIfAborted();
	print(
		session
			? `Authenticated as ${formatUser(session.user)}.`
			: "Authenticated.",
	);
}

export async function runAuthStatus(
	options: AuthCommandOptions,
	ports: CommandPorts,
) {
	const { auth, print, signal } = ports;
	const apiUrl = auth.resolveApiUrl(options.apiUrl);
	const resolved = await auth.resolveToken(apiUrl);
	signal.throwIfAborted();
	if (!resolved) {
		print("Not authenticated. Run `lapdog auth login` to sign in.");
		return 1;
	}

	const session = await auth.fetchSession(
		apiUrl,
		resolved.token,
		(input, init) => auth.fetch(input, { ...init, signal }),
	);
	if (!session) {
		print(
			"Not authenticated (stored token is invalid or expired). Run `lapdog auth login` to sign in again.",
		);
		return 1;
	}

	const sourceLabel = resolved.source === "env" ? " via LAPDOG_TOKEN" : "";
	print(
		`Authenticated as ${formatUser(session.user)} (${apiUrl}${sourceLabel}).`,
	);
}
