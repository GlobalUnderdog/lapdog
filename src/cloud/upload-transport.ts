import { ORPCError } from "@orpc/client";
import { MAX_LOG_BYTES } from "../core/records.js";
import { CloudStoreError } from "../core/store.js";
import type { FetchLike } from "../lib/auth-client.js";
import { resolveApiUrl, resolveToken } from "../lib/auth-store.js";
import { isPublic } from "../lib/clis/gh.js";
import { type CloudClient, createCloudClient } from "./client.js";

export const API_TIMEOUT_MS = 30_000;
export const PUT_TIMEOUT_MS = 60_000;

export interface UploadDeps {
	requireApp?: boolean;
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

export interface UploadContext {
	client: CloudClient;
	fetchImpl: FetchLike;
	stdout: (line: string) => void;
	stderr: (line: string) => void;
	putTimeoutMs: number;
	maxLogBytes: number;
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

export function isMissingAppError(error: unknown): boolean {
	return error instanceof ORPCError && error.status === 412;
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

export async function resolveUploadContext(
	repo: string,
	deps: UploadDeps = {},
): Promise<UploadContext> {
	const apiUrl = deps.apiUrl ?? resolveApiUrl();
	const tokenResolver = deps.resolveToken ?? resolveToken;
	const auth = await tokenResolver(apiUrl);
	if (!auth) {
		throw new CloudStoreError(
			"not_authenticated",
			"not authenticated with lapdog cloud",
		);
	}

	const fetchImpl = deps.fetchImpl ?? fetch;
	const stdout = deps.stdout ?? console.log;
	const stderr = deps.stderr ?? console.error;
	const apiTimeoutMs = deps.apiTimeoutMs ?? API_TIMEOUT_MS;
	const putTimeoutMs = deps.putTimeoutMs ?? PUT_TIMEOUT_MS;
	const maxLogBytes = deps.maxLogBytes ?? MAX_LOG_BYTES;
	const requireApp = deps.requireApp ?? !(await isPublic(repo));

	const client = createCloudClient({
		apiUrl,
		token: auth.token,
		requireApp,
		fetchImpl,
		timeoutMs: apiTimeoutMs,
	});

	return {
		client,
		fetchImpl,
		stdout,
		stderr,
		putTimeoutMs,
		maxLogBytes,
	};
}

export function classifyCloudError(
	error: unknown,
	localLocation?: string,
): CloudStoreError {
	if (error instanceof CloudStoreError) {
		return error;
	}
	if (isMissingAppError(error)) {
		return new CloudStoreError(
			"missing_app",
			"Automatic upload requires a GitHub App installation",
			{ localLocation },
		);
	}
	if (isUnauthenticatedError(error)) {
		return new CloudStoreError(
			"unauthenticated",
			"lapdog login expired; run lapdog auth login",
			{ localLocation },
		);
	}
	return new CloudStoreError("upload_failed", describeError(error), {
		localLocation,
	});
}
