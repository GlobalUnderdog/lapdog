import { failedStatus, passedStatus } from "./status.js";
export function runResultPost(record) {
    const name = `run/${record.name}`;
    const seconds = Math.round(record.durationMs / 1000);
    return record.outcome === "passed"
        ? passedStatus(name, seconds)
        : failedStatus(name, seconds, record.outcome === "timed-out"
            ? "timeout"
            : record.exitCode === null
                ? "no exit code"
                : `exit ${record.exitCode}`);
}
