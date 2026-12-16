import { ORPCError } from "@orpc/client";
import type { FetchLike } from "../lib/auth-client.js";
import { resolveApiUrl, resolveToken } from "../lib/auth-store.js";
import { isPublic } from "../lib/clis/gh.js";
import { createCloudClient } from "./client.js";
import { type CreateChecksInput, MAX_LOG_BYTES } from "./contract.js";

export const API_TIMEOUT_MS = 30_000;
export const PUT_TIMEOUT_MS = 60_000;

export interface UploadPostInput {
	context: string;
	state: "pending" | "success" | "failure" | "error";
	description: string;
}

export interface UploadLogInput {
	check: { name: string };
	log?: string;
}

export interface UploadChecksParams {
	repo: string;
	sha: string;
	branch: string;
	posts: UploadPostInput[];
	logs: UploadLogInput[];
	noUpload?: boolean;
}

export interface UploadDeps {
	strict?: boolean;
	apiUrl?: string;
	resolveToken?: (
		apiUrl: string,
	) => Promise<{ token: string; source: "env" | "store" } | null>;
	fetchImpl?: FetchLike;
	stdout?: (line: string) => void;
	stderr?: (line: string) => void;
	apiTimeoutMs?: number;
	putTimeoutMs?: number;
	maxLogBytes?: number;
}

const encoder = new TextEncoder();

function formatTrimHeader(omittedBytes: number, localLogPath: string): string {
	return `lapdog: first ${omittedBytes} bytes not uploaded; full log in ${localLogPath}\n`;
}

export function prepareLogForUpload(
	content: string,
	localLogPath: string,
	maxBytes: number = MAX_LOG_BYTES,
): Uint8Array {
	const bytes = encoder.encode(content);
	if (bytes.byteLength <= maxBytes) {
		return bytes;
	}

	// Fixed-point calculation so the header's byte count matches the exact
	// number of omitted leading bytes and total size stays within maxBytes.
	let omitted = bytes.byteLength;
	for (let i = 0; i < 4; i++) {
		const headerBytes = encoder.encode(formatTrimHeader(omitted, localLogPath));
		const budget = Math.max(0, maxBytes - headerBytes.byteLength);
		const nextOmitted = Math.max(0, bytes.byteLength - budget);
		if (nextOmitted === omitted) {
			const combined = new Uint8Array(
				headerBytes.byteLength + (bytes.byteLength - omitted),
			);
			combined.set(headerBytes, 0);
			combined.set(bytes.subarray(omitted), headerBytes.byteLength);
			return combined;
		}
		omitted = nextOmitted;
	}

	const headerBytes = encoder.encode(formatTrimHeader(omitted, localLogPath));
	const keepBytes = Math.max(0, maxBytes - headerBytes.byteLength);
	const start = bytes.byteLength - keepBytes;
	const combined = new Uint8Array(headerBytes.byteLength + keepBytes);
	combined.set(headerBytes, 0);
	combined.set(bytes.subarray(start), headerBytes.byteLength);
	return combined;
}

export function isUnauthenticatedError(error: unknown): boolean {
	if (error instanceof ORPCError) {
		return error.code === "UNAUTHENTICATED" || error.status === 401;
	}
	return false;
}

export function describeError(error: unknown): string {
	if (error instanceof ORPCError) {
		return error.message || error.code;
	}
	if (error instanceof Error) {
		return error.message;
	}
	return String(error);
}

export async function putBlob(
	uploadUrl: string,
	body: Uint8Array,
	fetchImpl: FetchLike,
	timeoutMs: number,
	contentType = "text/plain",
): Promise<boolean> {
	try {
		const response = await fetchImpl(uploadUrl, {
			method: "PUT",
			headers: {
				"Content-Type": contentType,
			},
			body: Buffer.from(body),
			signal: AbortSignal.timeout(timeoutMs),
		});
		if (response.ok) {
			return true;
		}
		if (response.status === 400) {
			const text = await response.text().catch(() => "");
			if (text.toLowerCase().includes("already exists")) {
				return true;
			}
		}
		return false;
	} catch {
		return false;
	}
}

function buildUploadChecks(
	posts: UploadPostInput[],
	logs: UploadLogInput[],
	sha7: string,
	maxLogBytes: number,
): {
	checks: CreateChecksInput["checks"];
	preparedLogs: Map<string, Uint8Array>;
} {
	const logsByName = new Map<string, string>();
	for (const entry of logs) {
		logsByName.set(entry.check.name, entry.log ?? "");
	}

	const preparedLogs = new Map<string, Uint8Array>();
	const checks: CreateChecksInput["checks"] = [];
	for (const post of posts) {
		if (post.state !== "success" && post.state !== "failure") {
			continue;
		}
		const name = post.context.replace(/^lapdog\//, "");
		const rawLog = logsByName.get(name);
		if (rawLog === undefined) {
			checks.push({
				name,
				state: post.state,
				description: post.description,
			});
		} else {
			const localPath = `.git/lapdog/logs/${sha7}/${name}.log`;
			const bytes = prepareLogForUpload(rawLog, localPath, maxLogBytes);
			preparedLogs.set(name, bytes);
			checks.push({
				name,
				state: post.state,
				description: post.description,
				logBytes: bytes.byteLength,
			});
		}
	}

	return { checks, preparedLogs };
}

function reportApiError(
	error: unknown,
	action: string,
	sha7: string,
	stderr: (line: string) => void,
): void {
	if (isUnauthenticatedError(error)) {
		stderr(
			"warning: lapdog login expired; run lapdog auth login to upload logs",
		);
		return;
	}
	stderr(
		`warning: ${action} (${describeError(error)}); they are in .git/lapdog/logs/${sha7}/`,
	);
}

export async function uploadChecks(
	params: UploadChecksParams,
	deps: UploadDeps = {},
): Promise<{ id: string; url: string } | undefined> {
	if (params.noUpload || params.posts.length === 0) {
		return;
	}

	const apiUrl = deps.apiUrl ?? resolveApiUrl();
	const tokenResolver = deps.resolveToken ?? resolveToken;
	const auth = await tokenResolver(apiUrl);
	if (!auth) {
		return;
	}

	const fetchImpl = deps.fetchImpl ?? fetch;
	const stdout = deps.stdout ?? console.log;
	const stderr = deps.stderr ?? console.error;
	const apiTimeoutMs = deps.apiTimeoutMs ?? API_TIMEOUT_MS;
	const putTimeoutMs = deps.putTimeoutMs ?? PUT_TIMEOUT_MS;
	const maxLogBytes = deps.maxLogBytes ?? MAX_LOG_BYTES;
	const sha7 = params.sha.slice(0, 7);

	const { checks, preparedLogs } = buildUploadChecks(
		params.posts,
		params.logs,
		sha7,
		maxLogBytes,
	);
	if (checks.length === 0) {
		return;
	}

	const client = createCloudClient({
		apiUrl,
		token: auth.token,
		requireApp: !(deps.strict || (await isPublic(params.repo))),
		fetchImpl,
		timeoutMs: apiTimeoutMs,
	});

	let created: Awaited<ReturnType<typeof client.checks.create>>;
	try {
		created = await client.checks.create({
			repo: params.repo,
			sha: params.sha,
			branch: params.branch,
			checks,
		});
	} catch (error) {
		if (deps.strict) throw error;
		if (error instanceof ORPCError && error.status === 412) return;
		reportApiError(error, "could not upload logs", sha7, stderr);
		return;
	}

	for (const upload of created.uploads) {
		const body = preparedLogs.get(upload.check);
		if (!body) {
			continue;
		}
		if (
			!(await putBlob(upload.uploadUrl, body, fetchImpl, putTimeoutMs)) &&
			deps.strict
		)
			throw new Error("Log upload failed");
	}

	let finalized: Awaited<ReturnType<typeof client.checks.finalize>>;
	try {
		finalized = await client.checks.finalize({ id: created.id });
	} catch (error) {
		reportApiError(error, "could not finalize log upload", sha7, stderr);
		return;
	}

	if (finalized.missing.length > 0) {
		stderr(
			`warning: could not upload logs for ${finalized.missing.join(", ")}; they are in .git/lapdog/logs/${sha7}/`,
		);
	}

	const uploadedCount = Math.max(
		0,
		created.uploads.length - finalized.missing.length,
	);
	stdout(
		`uploaded ${uploadedCount} log${uploadedCount === 1 ? "" : "s"}: ${created.url}`,
	);
	return { id: created.id, url: created.url };
}
