import { type RunRecord, runResultPost } from "../core/run-record.js";
import { ShaSchema } from "./contract.js";
import {
	prepareLogForUpload,
	putBlob,
	reportUploadError,
	resolveUploadContext,
	type UploadDeps,
} from "./upload-transport.js";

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

export async function uploadRun(
	params: UploadRunParams,
	deps: UploadDeps = {},
): Promise<{ id: string; url: string } | undefined> {
	if (params.noUpload) {
		return;
	}

	const ctx = await resolveUploadContext(params.repo, deps);
	if (!ctx) {
		return;
	}

	const {
		client,
		fetchImpl,
		stdout,
		stderr,
		putTimeoutMs,
		maxLogBytes,
		strict,
	} = ctx;
	const localLocation = `it is in .git/lapdog/runs/${params.localId}/`;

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
			outcome: params.record.outcome,
			exitCode: params.record.exitCode,
			durationMs: params.record.durationMs,
			startedAt: params.record.startedAt,
			localId: params.localId,
			logBytes: preparedLog?.byteLength,
		});
	} catch (error) {
		reportUploadError(error, {
			action: "could not upload log",
			itemLabel: "logs",
			localLocation,
			strict,
			stderr,
		});
		return;
	}

	if (created.uploadUrl && preparedLog) {
		const ok = await putBlob(
			created.uploadUrl,
			preparedLog,
			fetchImpl,
			putTimeoutMs,
		);
		if (!ok && strict) {
			throw new Error("Log upload failed");
		}
	}

	let finalized: Awaited<ReturnType<typeof client.runs.finalize>>;
	try {
		finalized = await client.runs.finalize({ id: created.id });
	} catch (error) {
		reportUploadError(error, {
			action: "could not finalize log upload",
			itemLabel: "logs",
			localLocation,
			strict,
			stderr,
		});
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
