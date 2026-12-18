import { checkCompleted, describeCheck } from "../core/outcomes.js";
import { errorMessage } from "../lib/clis/process.js";
import { runWorkflowWithAct } from "./act-driver.js";
import { planRun } from "./plan.js";
import { preflight } from "./preflight.js";
import { publishChecks } from "./publish.js";
import { shutdownRun } from "./run-state.js";
import { resolveJobs } from "./schedule.js";
import { runScheduled } from "./scheduler-driver.js";
export async function runChecks(options, ports) {
    const info = await preflight(options, ports);
    await ports.push(info.branch, options.noPush, info.sha, ports.log, ports.signal);
    ports.signal.throwIfAborted();
    const state = {
        phase: "running",
        stop: new AbortController(),
        toRun: [],
        results: new Map(),
        pendingPosted: new Set(),
        pendingDone: new Set(),
        finalPosts: new Map(),
        workers: new Set(),
        sha: info.sha,
        post: ports.postStatus.bind(null, info.slug),
    };
    ports.onInterrupt((deadline) => shutdownRun(state, deadline));
    try {
        const store = await ports.createCLIStore({ cwd: info.root, context: info });
        const latestStatuses = await store
            .listChecks(info.sha)
            .then(({ checks }) => new Map(checks.map((check) => [check.name, check])))
            .catch((error) => {
            ports.log(`warning: could not read earlier results (${errorMessage(error)}); running every selected Check`);
            return new Map();
        });
        const changed = await ports.changedFiles(info.defaultBranch, info.root);
        const plan = planRun(info.checks, {
            only: options.only,
            force: options.force,
            latest: latestStatuses,
            changed,
        });
        state.toRun = plan.run;
        for (const check of plan.run) {
            const status = latestStatuses.get(check.name)?.outcome;
            if (status && !checkCompleted(status))
                ports.log(`${check.name}  latest result is ${status.status} (${describeCheck(status)}); running it again`);
        }
        if (state.stop.signal.aborted)
            return;
        const execution = info.workflow
            ? runWorkflowWithAct(info.workflow, plan.run, state, options.jobs, info.root, ports, info.repo.name)
            : runScheduled(plan.run, state, resolveJobs(options.jobs, info.jobs), info.root, ports);
        state.workers.add(execution);
        const { results, announceFailures } = await execution;
        state.workers.delete(execution);
        if (state.stop.signal.aborted)
            return;
        state.phase = "posting";
        return await publishChecks({
            plan,
            results,
            announceFailures,
            info,
            state,
            store,
            noUpload: options.noUpload,
            ports,
        });
    }
    catch (error) {
        if (!ports.signal.aborted)
            await shutdownRun(state, ports.now().getTime() + 10_000);
        throw error;
    }
}
