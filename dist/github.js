import { repoSlug } from "./git.js";
import { command } from "./proc.js";
// Every Commit Status post is bounded, so a hung gh call cannot block the
// exit an interrupt already requested.
const POST_TIMEOUT_MS = 10_000;
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isCommitStatus(value) {
    return (isRecord(value) &&
        (value.state === "pending" ||
            value.state === "success" ||
            value.state === "failure" ||
            value.state === "error") &&
        typeof value.context === "string" &&
        value.context.startsWith("lapdog/"));
}
// Latest lapdog/* state per context; first entry wins, since GitHub lists
// newest first. The top-level combined state is ignored.
export async function statuses(sha) {
    try {
        const response = await command([
            "gh",
            "api",
            `repos/${await repoSlug()}/commits/${sha}/status?per_page=100`,
        ]);
        const combined = JSON.parse(response.stdout);
        if (!(isRecord(combined) && Array.isArray(combined.statuses)))
            return new Map();
        const latest = new Map();
        for (const status of combined.statuses) {
            if (isCommitStatus(status) && !latest.has(status.context))
                latest.set(status.context, {
                    state: status.state,
                    description: typeof status.description === "string" ? status.description : "",
                });
        }
        return latest;
    }
    catch {
        return new Map();
    }
}
export function postPending(check, sha) {
    return postStatus({
        context: `lapdog/${check.name}`,
        state: "pending",
        description: "running…",
    }, sha);
}
export async function postStatus(post, sha, timeout = POST_TIMEOUT_MS) {
    const { context, state, description } = post;
    try {
        await command([
            "gh",
            "api",
            `repos/${await repoSlug()}/statuses/${sha}`,
            "-f",
            `state=${state}`,
            "-f",
            `context=${context}`,
            "-f",
            `description=${description}`,
        ], process.cwd(), timeout);
        return true;
    }
    catch {
        if (state !== "error") {
            console.error(`error: failed to post Commit Status ${context} to GitHub; run gh auth login, then lapdog`);
        }
        return false;
    }
}
