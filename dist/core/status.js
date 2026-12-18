import { checkCompleted, describeCheck, } from "./outcomes.js";
export const DEFAULT_STATUS_URL = "https://lapdog.globalunderdog.com";
export const STATUS_PREFIX = "lapdog/";
export function statusContext(name) {
    return STATUS_PREFIX + name;
}
export function pendingStatus(name) {
    return {
        context: statusContext(name),
        state: "pending",
        description: "running…",
    };
}
export function interruptedStatus(name) {
    return {
        context: statusContext(name),
        state: "error",
        description: "interrupted",
    };
}
export function passedStatus(name, seconds) {
    return {
        context: statusContext(name),
        state: "success",
        description: `passed in ${seconds}s`,
    };
}
export function failedStatus(name, seconds, reason) {
    return {
        context: statusContext(name),
        state: "failure",
        description: `failed in ${seconds}s (${reason})`,
    };
}
export function checkStatus(name, outcome) {
    if (outcome.status === "timed-out" && !outcome.incomplete)
        return failedStatus(name, Math.round(outcome.durationMs / 1000), "timeout");
    const state = outcome.status === "passed" || outcome.status === "path-skipped"
        ? "success"
        : checkCompleted(outcome)
            ? "failure"
            : "error";
    return {
        context: statusContext(name),
        state,
        description: describeCheck(outcome),
    };
}
