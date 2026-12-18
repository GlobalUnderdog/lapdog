import { checkCompleted, checkFailed, } from "../core/outcomes.js";
import { checkStatus, interruptedStatus, statusContext, } from "../core/status.js";
import { isPosted } from "./checks.js";
export function checkOutcome(result) {
    const durationMs = result.duration * 1000;
    if (result.timedOut) {
        return {
            status: "timed-out",
            durationMs,
            incomplete: result.status === "error",
        };
    }
    switch (result.status) {
        case "blocked":
            return { status: "blocked", blockedOn: result.blockedOn ?? [] };
        case "path-skipped":
            return { status: "path-skipped" };
        case "passed":
            return { status: "passed", durationMs };
        case "failed":
            return { status: "failed", durationMs, exitCode: result.code ?? null };
        case "error":
            return {
                status: "error",
                durationMs,
                reason: result.errorReason ?? "act exited without a result",
            };
    }
}
export function resultPost(result) {
    return checkStatus(result.check.name, checkOutcome(result));
}
export function outcome(plan, results, sha, notRun = []) {
    const byName = new Map([...plan.skipped, ...results].map((result) => [result.check.name, result]));
    const ordered = plan.selected.flatMap((check) => byName.get(check.name) ?? []);
    const posted = ordered.filter(isPosted);
    const logs = posted.filter((result) => result.status === "passed" ||
        result.status === "failed" ||
        (result.status === "error" && result.log !== undefined));
    const states = ordered.map((result) => result.status === "reused" ? result.stored.outcome : checkOutcome(result));
    // An incomplete timeout posts Commit Status `error`, so it counts as errored.
    const failed = states.filter((outcome) => outcome.status === "failed" ||
        (outcome.status === "timed-out" && checkCompleted(outcome))).length;
    const blocked = states.filter(({ status }) => status === "blocked").length;
    const errored = states.filter((outcome) => !checkCompleted(outcome)).length;
    const failures = states.filter(checkFailed).length;
    const passed = states.filter(({ status }) => status === "passed").length;
    const pathSkipped = states.filter(({ status }) => status === "path-skipped").length;
    const countEntries = [
        ...(failures > 0
            ? [
                [failed, "failed"],
                [blocked, "blocked"],
                [errored, "errored"],
            ]
            : [
                [passed, "passed"],
                [pathSkipped, "path-skipped"],
            ]),
        ...(notRun.length > 0 ? [[notRun.length, "not run"]] : []),
    ];
    const counts = countEntries
        .filter(([count]) => count > 0)
        .map(([count, label]) => `${count} ${label}`)
        .join(", ");
    const noRunMessage = posted.length === 0
        ? plan.selected.length > 0
            ? `0 Checks run on ${sha.slice(0, 7)}; ${counts}. --force runs them again`
            : `0 Checks run on ${sha.slice(0, 7)}; ${counts}`
        : undefined;
    return {
        results: ordered,
        notRun,
        logs,
        width: Math.max(0, ...plan.selected.map((check) => check.name.length), ...notRun.map((entry) => entry.job.length)),
        selected: plan.selected.length,
        notRunCount: notRun.length,
        failures,
        checks: [
            ...posted.filter((result) => result.status === "path-skipped"),
            ...posted.filter((result) => result.status !== "path-skipped"),
        ].map((result) => ({
            name: result.check.name,
            outcome: checkOutcome(result),
        })),
        message: noRunMessage,
        exitCode: failures > 0 ? 1 : 0,
    };
}
export function postingOutcome(run, repo, sha, { posted, pendingFailures, finalFailures, }) {
    const notRunSuffix = run.notRunCount && run.notRunCount > 0
        ? `, ${run.notRunCount} not run`
        : "";
    const totals = `${run.failures
        ? `${run.failures} of ${run.selected} Checks failed`
        : `all ${run.selected} Checks passed`}${notRunSuffix}`;
    return {
        message: posted > 0
            ? `\nposted ${posted} Commit Status${posted === 1 ? "" : "es"} to ${repo} ${sha.slice(0, 7)}; ${totals}`
            : undefined,
        exitCode: pendingFailures > 0 || finalFailures > 0 ? 1 : run.exitCode,
    };
}
export function shutdownPosts(run, completed, pendingPosted) {
    return run.flatMap((check) => {
        const result = completed.get(check.name);
        if (result)
            return [resultPost(result)];
        const context = statusContext(check.name);
        if (!pendingPosted.has(context))
            return [];
        return [interruptedStatus(check.name)];
    });
}
