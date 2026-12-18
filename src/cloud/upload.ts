import type { CheckRecord } from "../core/store.js";
import type { CreateChecksInput } from "./contract.js";
import {
	prepareLogForUpload,
	putBlob,
	reportUploadError,
	resolveUploadContext,
	type UploadDeps,
} from "./upload-transport.js";

export interface UploadLogInput {
	check: { name: string };
	log?: string;
	localPath?: string;
}

export interface UploadChecksParams {
	repo: string;
	sha: string;
	branch: string;
	checks: CheckRecord[];
	logs: UploadLogInput[];
	notRun?: CreateChecksInput["notRun"];
	noUpload?: boolean;
}

function buildUploadChecks(
	records: CheckRecord[],
	logs: UploadLogInput[],
	maxLogBytes: number,
): {
	checks: CreateChecksInput["checks"];
	preparedLogs: Map<string, Uint8Array>;
} {
	const logsByName = new Map<string, UploadLogInput>();
	for (const entry of logs) {
		logsByName.set(entry.check.name, entry);
	}

	const preparedLogs = new Map<string, Uint8Array>();
	const checks: CreateChecksInput["checks"] = [];
	for (const record of records) {
		const rawLog = logsByName.get(record.name);
		if (rawLog === undefined) {
			checks.push(record);
		} else {
			const localPath = rawLog.localPath ?? "the Local Store";
			const bytes = prepareLogForUpload(
				rawLog.log ?? "",
				localPath,
				maxLogBytes,
			);
			preparedLogs.set(record.name, bytes);
			checks.push({ ...record, logBytes: bytes.byteLength });
		}
	}

	return { checks, preparedLogs };
}

export async function uploadChecks(
	params: UploadChecksParams,
	deps: UploadDeps = {},
): Promise<{ id: string; url: string } | undefined> {
	if (params.noUpload || params.checks.length === 0) {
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
	const paths = params.logs.flatMap((entry) =>
		entry.localPath ? [entry.localPath] : [],
	);
	const localLocation =
		paths.length > 0 ? `local logs: ${paths.join(", ")}` : undefined;

	const { checks, preparedLogs } = buildUploadChecks(
		params.checks,
		params.logs,
		maxLogBytes,
	);
	if (checks.length === 0) {
		return;
	}

	let created: Awaited<ReturnType<typeof client.checks.create>>;
	try {
		created = await client.checks.create({
			repo: params.repo,
			sha: params.sha,
			branch: params.branch,
			checks,
			...(params.notRun ? { notRun: params.notRun } : {}),
		});
	} catch (error) {
		if (deps.throwOnCreateError) throw error;
		reportUploadError(error, {
			action: "could not upload logs",
			itemLabel: "logs",
			localLocation,
			strict,
			stderr,
		});
		return;
	}

	for (const upload of created.uploads) {
		const body = preparedLogs.get(upload.check);
		if (!body) {
			continue;
		}
		if (
			!(await putBlob(upload.uploadUrl, body, fetchImpl, putTimeoutMs)) &&
			strict
		)
			throw new Error("Log upload failed");
	}

	let finalized: Awaited<ReturnType<typeof client.checks.finalize>>;
	try {
		finalized = await client.checks.finalize({ id: created.id });
	} catch (error) {
		reportUploadError(error, {
			action: "could not finalize log upload",
			itemLabel: "logs",
			localLocation,
			stderr,
		});
		return;
	}

	if (finalized.missing.length > 0) {
		stderr(
			`warning: could not upload logs for ${finalized.missing.join(", ")}${localLocation ? `; ${localLocation}` : ""}`,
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
