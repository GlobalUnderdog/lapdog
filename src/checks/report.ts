import type { Store } from "../core/store.js";
import { elapsedSince } from "../lib/elapsed.js";
import type { Result } from "./checks.js";
import type { NotRunJob } from "./workflow-scan.js";

export function printCheckResults(
	results: Result[],
	width: number,
	now: Date,
	notRun: NotRunJob[] = [],
): void {
	for (const result of results) {
		const name = result.check.name.padEnd(width);
		const final = result.status === "reused" ? result.outcome : result;
		const details: string[] = [];
		let label: string = final.status;
		if (final.status === "path-skipped") {
			label = "skipped";
			details.push("no matching changes");
		} else if (final.status === "blocked") {
			details.push(`depends on ${final.blockedOn?.join(", ")}`);
		} else {
			if (final.duration !== undefined)
				label = `${label.padEnd(7)}  ${final.duration}s`;
			if (final.status === "failed") {
				if (final.timedOut) details.push("timeout");
				else if (final.code !== undefined) details.push(`exit ${final.code}`);
			} else if (final.status === "error") {
				if (final.timedOut) details.push("timeout");
				else if (final.errorReason) details.push(final.errorReason);
			}
		}
		if (result.status === "reused") details.push(reuseNote(result, now));
		console.log(
			`${name}  ${label}${details.length > 0 ? `  ${details.join(", ")}` : ""}`,
		);
	}
	for (const entry of notRun) {
		console.log(`${entry.job.padEnd(width)}  not run  ${entry.reason}`);
	}
}

function reuseNote(
	result: Extract<Result, { status: "reused" }>,
	now: Date,
): string {
	if (result.outcome.status === "blocked") return "reused";
	const age = elapsedSince(result.stored.createdAt, now);
	const author = result.stored.creator && `by ${result.stored.creator}`;
	const provenance = [age, author].filter(Boolean).join(" ");
	return provenance ? `reused, ${provenance}` : "reused";
}

export async function printFailurePreviews(
	results: Result[],
	store: Store & {
		checkLogPath?: (
			commit: string,
			name: string,
		) => Promise<string | undefined>;
	},
	sha: string,
	localPaths?: ReadonlyMap<string, string>,
): Promise<void> {
	for (const result of results) {
		const reused = result.status === "reused";
		const status = reused ? result.outcome.status : result.status;
		if (status !== "failed" && status !== "error") continue;
		const log = reused
			? await store.readCheckLog(sha, result.check.name).catch(() => undefined)
			: result.log;
		if (log === undefined) {
			if (reused && result.stored.targetUrl)
				console.log(`${result.check.name} result: ${result.stored.targetUrl}`);
			continue;
		}
		if (log.length > 1500) {
			console.log(
				`\n${result.check.name} output (last 1,500 of ${log.length} chars):\n${log.slice(-1500)}`,
			);
		} else {
			console.log(`\n${result.check.name} output:\n${log}`);
		}
		const path = reused
			? await store.checkLogPath?.(sha, result.check.name)
			: localPaths?.get(result.check.name);
		if (path) console.log(`full log: ${path}`);
		else if (reused && result.stored.targetUrl)
			console.log(`${result.check.name} result: ${result.stored.targetUrl}`);
	}
}
