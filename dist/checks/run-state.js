import { shutdownPosts } from "./outcome.js";
export function postFinal(state, post, timeout) {
    const existing = state.finalPosts.get(post.context);
    if (existing)
        return existing;
    const posted = state.post(post, state.sha, timeout);
    state.finalPosts.set(post.context, posted);
    return posted;
}
async function postShutdownStatuses(state, completed, deadline) {
    // A pending post must settle before a replacement for its context starts.
    await Promise.all(state.pendingDone);
    for (const post of shutdownPosts(state.toRun, completed, state.pendingPosted)) {
        if (state.finalPosts.has(post.context))
            continue;
        const remaining = deadline - Date.now();
        if (remaining <= 0)
            break;
        await postFinal(state, post, remaining);
    }
    await Promise.all(state.finalPosts.values());
}
export async function shutdownRun(state, deadline) {
    state.stop.abort();
    if (state.phase === "done")
        return;
    if (state.phase === "posting") {
        await Promise.all(state.finalPosts.values());
        return;
    }
    state.stopScheduling?.();
    const completed = new Map(state.results);
    await Promise.allSettled(state.workers);
    await postShutdownStatuses(state, completed, deadline);
}
