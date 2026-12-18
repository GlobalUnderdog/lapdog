import { elapsedSince } from "../lib/elapsed.js";
import { checkOutcome } from "./outcome.js";
export function printCheckResults(results, width, now, notRun, print) {
    for (const result of results) {
        const name = result.check.name.padEnd(width);
        const final = result.status === "reused" ? result.stored.outcome : checkOutcome(result);
        const details = [];
        let label = final.status;
        if (final.status === "path-skipped") {
            label = "skipped";
            details.push("no matching changes");
        }
        else if (final.status === "blocked") {
            details.push(`depends on ${final.blockedOn.join(", ")}`);
        }
        else {
            label = `${label.padEnd(7)}  ${Math.round(final.durationMs / 1000)}s`;
            if (final.status === "failed" && final.exitCode !== null)
                details.push(`exit ${final.exitCode}`);
            if (final.status === "error")
                details.push(final.reason);
        }
        if (result.status === "reused")
            details.push(reuseNote(result, now));
        print(`${name}  ${label}${details.length > 0 ? `  ${details.join(", ")}` : ""}`);
    }
    for (const entry of notRun) {
        print(`${entry.job.padEnd(width)}  not run  ${entry.reason}`);
    }
}
function reuseNote(result, now) {
    if (result.stored.outcome.status === "blocked")
        return "reused";
    const age = elapsedSince(result.stored.createdAt, now);
    const author = result.stored.uploader && `by ${result.stored.uploader}`;
    const provenance = [age, author].filter(Boolean).join(" ");
    return provenance ? `reused, ${provenance}` : "reused";
}
export async function printFailurePreviews(results, store, sha, print, localPaths) {
    for (const result of results) {
        const reused = result.status === "reused";
        const status = reused ? result.stored.outcome.status : result.status;
        if (status !== "failed" && status !== "error" && status !== "timed-out")
            continue;
        const stored = reused
            ? await store
                .readLog({ kind: "check", commit: sha, name: result.check.name })
                .catch(() => undefined)
            : undefined;
        const log = reused ? stored?.content : result.log;
        if (log === undefined) {
            continue;
        }
        if (log.length > 1500) {
            print(`\n${result.check.name} output (last 1,500 of ${log.length} chars):\n${log.slice(-1500)}`);
        }
        else {
            print(`\n${result.check.name} output:\n${log}`);
        }
        const path = reused
            ? stored?.localPath
            : localPaths?.get(result.check.name);
        if (path)
            print(`full log: ${path}`);
    }
}
