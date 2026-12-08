import type { Check } from "./config.js";

// The Run's job limit: --jobs wins, then local-ci.yml's jobs, else every
// ready Check runs at once.
export function resolveJobs(cliJobs?: number, configJobs?: number): number {
	return cliJobs ?? configJobs ?? Number.POSITIVE_INFINITY;
}

export type Event =
	| { type: "announced"; name: string }
	| { type: "finished"; name: string; passed: boolean }
	| { type: "interrupted" };

export type Command =
	| { type: "announce"; check: Check }
	| { type: "start"; check: Check }
	| { type: "block"; check: Check; on: string[] };

type Phase =
	| "announcing"
	| "announced"
	| "running"
	| "passed"
	| "failed"
	| "blocked";

type State = {
	run: readonly Check[];
	jobs: number;
	phases: ReadonlyMap<string, Phase>;
	done: boolean;
};

type Transition = { state: State; commands: Command[]; done: boolean };

function advance(
	state: State,
	phases: Map<string, Phase>,
	announcedIndex = -1,
): Transition {
	const commands: Command[] = [];
	const finish = (done: boolean): Transition => ({
		state: { ...state, phases, done },
		commands,
		done,
	});
	const announceFrom = (index: number): boolean => {
		for (const check of state.run.slice(index)) {
			if (phases.has(check.name)) continue;
			if (check.depends_on.every((name) => phases.get(name) === "passed")) {
				phases.set(check.name, "announcing");
				commands.push({ type: "announce", check });
				return true;
			}
		}
		return false;
	};
	let running = [...phases.values()].filter(
		(phase) => phase === "running",
	).length;
	const startCheck = (check: Check) => {
		if (running >= state.jobs) return;
		phases.set(check.name, "running");
		running += 1;
		commands.push({ type: "start", check });
	};
	const startWaiting = () => {
		for (const check of state.run) {
			if (running >= state.jobs) break;
			if (phases.get(check.name) === "announced") startCheck(check);
		}
	};

	const justAnnounced = state.run[announcedIndex];
	if (justAnnounced) {
		startCheck(justAnnounced);
		// Finish the current pass through the list before revisiting Checks
		// that became ready while a pending post was in flight.
		if (announceFrom(announcedIndex + 1)) return finish(false);
		startWaiting();
	} else if ([...phases.values()].includes("announcing")) {
		return finish(false);
	}

	// Wait for every direct dependency so the block command includes all
	// blockers. Repeat because a newly blocked Check can block an earlier one.
	let foundBlock: boolean;
	do {
		foundBlock = false;
		for (const check of state.run) {
			if (phases.has(check.name)) continue;
			const dependencies = check.depends_on.map((name) => phases.get(name));
			if (
				!dependencies.every(
					(phase) =>
						phase === "passed" || phase === "failed" || phase === "blocked",
				)
			)
				continue;
			const on = check.depends_on.filter(
				(name) => phases.get(name) !== "passed",
			);
			if (on.length === 0) continue;
			phases.set(check.name, "blocked");
			commands.push({ type: "block", check, on });
			foundBlock = true;
		}
	} while (foundBlock);

	if (announceFrom(0)) return finish(false);
	startWaiting();
	return finish(running === 0);
}

export function start(run: readonly Check[], jobs: number): Transition {
	const phases = new Map<string, Phase>();
	return advance({ run, jobs, phases, done: false }, phases);
}

export function step(state: State, event: Event): Transition {
	if (state.done) return { state, commands: [], done: true };
	if (event.type === "interrupted")
		return { state: { ...state, done: true }, commands: [], done: true };

	if (
		event.type === "announced" &&
		state.phases.get(event.name) === "announcing"
	) {
		const phases = new Map(state.phases);
		phases.set(event.name, "announced");
		return advance(
			state,
			phases,
			state.run.findIndex((check) => check.name === event.name),
		);
	}
	if (event.type === "finished" && state.phases.get(event.name) === "running") {
		const phases = new Map(state.phases);
		phases.set(event.name, event.passed ? "passed" : "failed");
		return advance(state, phases);
	}
	return { state, commands: [], done: false };
}
