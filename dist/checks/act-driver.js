import { pendingStatus, statusContext } from "../core/status.js";
import { ActEventTracker } from "./act-events.js";
import { resultPost } from "./outcome.js";
import { postFinal } from "./run-state.js";
import { trimWorkflow } from "./workflow-scan.js";
export async function runWorkflowWithAct(workflow, run, state, jobs, root, ports, repoName) {
    if (run.length === 0)
        return { results: [], announceFailures: 0 };
    const keepJobIds = new Set(run.map((check) => workflow.scanned.jobIds.get(check.name) ?? check.name));
    const trimmedWorkflowYaml = trimWorkflow(workflow.yamlText, keepJobIds);
    const copyDir = await ports.act.prepareNeutralCopy({
        root,
        sha: state.sha,
        repoName,
        workflowRelPath: workflow.relPath,
        trimmedWorkflowYaml,
        signal: state.stop.signal,
    });
    const tracker = new ActEventTracker(run, workflow.scanned.jobIds, workflow.scanned.matrixLegs);
    const pendingByCheck = new Map();
    let announceFailures = 0;
    const timeoutMs = Math.max(1_000, run.reduce((sum, check) => sum + check.timeout * 1000, 0));
    const args = ports.act.buildActArgs({
        event: workflow.scanned.event,
        workflowPath: workflow.relPath,
        jobs,
        platforms: workflow.scanned.platforms,
    });
    try {
        const actResult = await ports.act.runActProcess({
            args,
            cwd: copyDir,
            timeoutMs,
            signal: state.stop.signal,
            onLine: (line) => {
                if (state.stop.signal.aborted)
                    return;
                const events = tracker.ingestLine(line, ports.now().getTime());
                for (const event of events) {
                    if (event.type === "pending") {
                        ports.log(`running ${event.check.name}…`);
                        const post = state
                            .post(pendingStatus(event.check.name), state.sha)
                            .then((posted) => {
                            if (posted) {
                                state.pendingPosted.add(statusContext(event.check.name));
                            }
                            else {
                                announceFailures += 1;
                            }
                        });
                        state.pendingDone.add(post);
                        pendingByCheck.set(event.check.name, post);
                        void post.finally(() => {
                            state.pendingDone.delete(post);
                        });
                    }
                    else if (event.type === "finished") {
                        state.results.set(event.result.check.name, event.result);
                        const pending = pendingByCheck.get(event.result.check.name);
                        const post = resultPost(event.result);
                        if (pending) {
                            void pending.then(() => {
                                if (!state.stop.signal.aborted)
                                    void postFinal(state, post);
                            });
                        }
                        else {
                            void postFinal(state, post);
                        }
                    }
                }
            },
        });
        if (state.stop.signal.aborted) {
            return { results: [...state.results.values()], announceFailures };
        }
        await Promise.all(state.pendingDone);
        const results = tracker.finalize(ports.now().getTime(), {
            timedOut: actResult.timedOut,
        });
        for (const res of results) {
            state.results.set(res.check.name, res);
        }
        return { results, announceFailures };
    }
    finally {
        await ports.act.removeNeutralCopy(copyDir);
    }
}
