import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { elapsedSince } from "../lib/elapsed.js";
import type { Result } from "./checks.js";

export function printCheckResults(
	results: Result[],
	width: number,
	now: Date,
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
			}
		}
		if (result.status === "reused") details.push(reuseNote(result, now));
		console.log(
			`${name}  ${label}${details.length > 0 ? `  ${details.join(", ")}` : ""}`,
		);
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
	logDir: string,
	sha: string,
): Promise<void> {
	for (const result of results) {
		const reused = result.status === "reused";
		if ((reused ? result.outcome.status : result.status) !== "failed") continue;
		const path = join(logDir, `${result.check.name}.log`);
		const log = reused
			? await readFile(path, "utf8").catch(() => undefined)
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
		console.log(
			`full log: .git/lapdog/logs/${sha.slice(0, 7)}/${result.check.name}.log`,
		);
	}
}
