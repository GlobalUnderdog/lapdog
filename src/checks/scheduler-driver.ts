import { pendingStatus, statusContext } from "../core/status.js";
import type { Check } from "../lib/check-config.js";
import type { CommandPorts } from "../lib/ports.js";
import { type Result, runCheck } from "./checks.js";
import { resultPost } from "./outcome.js";
import { postFinal, type RunState } from "./run-state.js";
import { type Event, start, step } from "./schedule.js";

export function runScheduled(
	run: Check[],
	state: RunState,
	jobs: number,
	root: string,
	ports: CommandPorts,
): Promise<{ results: Result[]; announceFailures: number }> {
	return new Promise((resolve, reject) => {
		let transition = start(run, jobs);
		let announceFailures = 0;
		const blocked: Result[] = [];
		const dispatch = (event: Event) => {
			if (transition.done) return;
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
								if (posted) state.pendingPosted.add(statusContext(check.name));
								else announceFailures += 1;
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
						const worker = runCheck(
							check,
							root,
							ports,
							state.sha,
							state.stop.signal,
						)
							.then((result) => {
								if (state.stop.signal.aborted) return;
								state.results.set(check.name, result);
								void postFinal(state, resultPost(result));
								dispatch({
									type: "finished",
									name: check.name,
									passed: result.status === "passed",
								});
							})
							.catch((error) => {
								if (!state.stop.signal.aborted) reject(error);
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
