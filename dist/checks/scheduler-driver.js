import { pendingStatus, statusContext } from "../core/status.js";
import { runCheck } from "./checks.js";
import { resultPost } from "./outcome.js";
import { postFinal } from "./run-state.js";
import { start, step } from "./schedule.js";
export function runScheduled(run, state, jobs, root, ports) {
    return new Promise((resolve, reject) => {
        let transition = start(run, jobs);
        let announceFailures = 0;
        const blocked = [];
        const dispatch = (event) => {
            if (transition.done)
                return;
            transition = step(transition.state, event);
            execute();
        };
        const execute = () => {
            for (const command of transition.commands) {
                const { check } = command;
                switch (command.type) {
                    case "announce": {
                        const post = state
                            .post(pendingStatus(check.name), state.sha)
                            .then((posted) => {
                            if (posted)
                                state.pendingPosted.add(statusContext(check.name));
                            else
                                announceFailures += 1;
                        });
                        state.pendingDone.add(post);
                        void post
                            .then(() => {
                            state.pendingDone.delete(post);
                            dispatch({ type: "announced", name: check.name });
                        })
                            .catch(reject);
                        break;
                    }
                    case "start": {
                        const worker = runCheck(check, root, ports, state.sha, state.stop.signal)
                            .then((result) => {
                            if (state.stop.signal.aborted)
                                return;
                            state.results.set(check.name, result);
                            void postFinal(state, resultPost(result));
                            dispatch({
                                type: "finished",
                                name: check.name,
                                passed: result.status === "passed",
                            });
                        })
                            .catch((error) => {
                            if (!state.stop.signal.aborted)
                                reject(error);
                        });
                        state.workers.add(worker);
                        void worker.finally(() => state.workers.delete(worker));
                        break;
                    }
                    case "block":
                        blocked.push({
                            check,
                            status: "blocked",
                            duration: 0,
                            blockedOn: command.on,
                        });
                        break;
                }
            }
            if (transition.done) {
                delete state.stopScheduling;
                resolve({
                    results: [...state.results.values(), ...blocked],
                    announceFailures,
                });
            }
        };
        state.stopScheduling = () => dispatch({ type: "interrupted" });
        execute();
    });
}
