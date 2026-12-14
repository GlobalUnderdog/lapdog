import { failedStatus, passedStatus } from "../core/status.js";
import { type RunRecord, runRecord } from "./store.js";

export function defaultName(argv: string[]) {
	const flag = argv.findIndex((arg, index) => index > 0 && arg.startsWith("-"));
	return (
		argv
			.slice(0, flag === -1 ? argv.length : flag)
			.join("-")
			.replace(/[^a-zA-Z0-9._-]+/g, "-")
			.replace(/^[^a-zA-Z0-9]+/, "")
			.replace(/-+/g, "-")
			.slice(0, 80)
			.replace(/-+$/, "") || "run"
	);
}

export function outcome(code: number | null) {
	if (code === null) return "timed-out";
	return code === 0 ? "passed" : "failed";
}

export function summary(record: RunRecord, id: string) {
	return `${record.name}  ${record.outcome}  ${Math.round(record.durationMs / 1000)}s\nrecorded ${id} for ${record.commit.slice(0, 7)} (${record.cleanTree ? "clean tree" : "uncommitted changes"})`;
}

export type Request = Pick<
	RunRecord,
	"command" | "commit" | "name" | "rerunOf"
>;
export function completedRecord(
	request: Request,
	cleanTree: boolean,
	start: Date,
	end: Date,
	exitCode: number | null,
): RunRecord {
	return runRecord.parse({
		...request,
		version: 1,
		cleanTree,
		startedAt: start.toISOString(),
		durationMs: end.getTime() - start.getTime(),
		exitCode,
		outcome: outcome(exitCode),
	});
}

export function resultPost(record: RunRecord) {
	const name = `run/${record.name}`;
	const seconds = Math.round(record.durationMs / 1000);
	return record.outcome === "passed"
		? passedStatus(name, seconds)
		: failedStatus(
				name,
				seconds,
				record.exitCode === null ? "timeout" : `exit ${record.exitCode}`,
			);
}
export function comparison(
	id: string,
	previous: RunRecord,
	current: RunRecord,
) {
	return current.outcome === previous.outcome
		? `matches ${id}: ${current.outcome}`
		: `differs from ${id}: was ${previous.outcome}, now ${current.outcome}`;
}
