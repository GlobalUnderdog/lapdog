import { ORPCError } from "@orpc/client";
import { type RunRecord, runResultPost } from "../core/run-record.js";
import { resolveApiUrl, resolveToken } from "../lib/auth-store.js";
import { isPublic } from "../lib/clis/gh.js";
import { createCloudClient } from "./client.js";
import { MAX_LOG_BYTES, ShaSchema } from "./contract.js";
import {
	API_TIMEOUT_MS,
	describeError,
	isUnauthenticatedError,
	PUT_TIMEOUT_MS,
	prepareLogForUpload,
	putBlob,
	type UploadDeps,
} from "./upload.js";

export const SHA256_SKIP_WARNING =
	"warning: not uploaded; the Cloud doesn't support SHA-256 repositories yet";

export interface UploadRunParams {
	repo: string;
	branch: string;
	localId: string;
	record: RunRecord;
	log?: string | Uint8Array;
	noUpload?: boolean;
}

const decoder = new TextDecoder();

function reportRunApiError(
	error: unknown,
	action: string,
	localId: string,
	stderr: (line: string) => void,
): void {
	if (isUnauthenticatedError(error)) {
		stderr(
			"warning: lapdog login expired; run lapdog auth login to upload logs",
		);
		return;
	}
	stderr(
		`warning: ${action} (${describeError(error)}); it is in .git/lapdog/runs/${localId}/`,
	);
}

export async function uploadRun(
	params: UploadRunParams,
	deps: UploadDeps = {},
): Promise<{ id: string; url: string } | undefined> {
	if (params.noUpload) {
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

	if (!ShaSchema.safeParse(params.record.commit).success) {
		stderr(SHA256_SKIP_WARNING);
		return;
	}

	const post = runResultPost(params.record);
	const state = post.state === "failure" ? "failure" : "success";
	const localLogPath = `.git/lapdog/runs/${params.localId}/attachments/output.log`;
	const logText =
		params.log === undefined
			? undefined
			: typeof params.log === "string"
				? params.log
				: decoder.decode(params.log);
	const preparedLog =
		logText === undefined
			? undefined
			: prepareLogForUpload(logText, localLogPath, maxLogBytes);

	const client = createCloudClient({
		apiUrl,
		token: auth.token,
		requireApp: !(deps.strict || (await isPublic(params.repo))),
		fetchImpl,
		timeoutMs: apiTimeoutMs,
	});

	let created: Awaited<ReturnType<typeof client.runs.create>>;
	try {
		created = await client.runs.create({
			repo: params.repo,
			sha: params.record.commit,
			branch: params.branch,
			name: params.record.name,
			argv: params.record.command.argv,
			cwd: params.record.command.cwd,
			state,
			description: post.description,
			startedAt: params.record.startedAt,
			localId: params.localId,
			logBytes: preparedLog?.byteLength,
		});
	} catch (error) {
		if (deps.strict) throw error;
		if (error instanceof ORPCError && error.status === 412) return;
		reportRunApiError(error, "could not upload log", params.localId, stderr);
		return;
	}

	if (created.uploadUrl && preparedLog) {
		const ok = await putBlob(
			created.uploadUrl,
			preparedLog,
			fetchImpl,
			putTimeoutMs,
		);
		if (!ok && deps.strict) {
			throw new Error("Log upload failed");
		}
	}

	let finalized: Awaited<ReturnType<typeof client.runs.finalize>>;
	try {
		finalized = await client.runs.finalize({ id: created.id });
	} catch (error) {
		if (deps.strict) throw error;
		reportRunApiError(
			error,
			"could not finalize log upload",
			params.localId,
			stderr,
		);
		return;
	}

	if (finalized.missing) {
		stderr(
			`warning: could not upload log for ${params.record.name}; it is in .git/lapdog/runs/${params.localId}/`,
		);
	}

	stdout(`uploaded log: ${created.url}`);
	return { id: created.id, url: created.url };
}
