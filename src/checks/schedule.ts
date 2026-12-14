import type { Check } from "../lib/check-config.js";

// The Run's job limit: --jobs wins, then lapdog.yml's jobs, else every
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

function advance(state: State, phases: Map<string, Phase>): Transition {
	const commands: Command[] = [];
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

	let slots =
		state.jobs -
		[...phases.values()].filter((phase) => phase === "running").length;
	for (const check of state.run) {
		if (
			!phases.has(check.name) &&
			check.depends_on.every((name) => phases.get(name) === "passed")
		) {
			phases.set(check.name, "announcing");
			commands.push({ type: "announce", check });
		}
		// Pending requests can settle out of order. Give the first ready
		// Check in config order the next slot once its request settles.
		if (phases.get(check.name) === "announcing") slots = 0;
		if (slots > 0 && phases.get(check.name) === "announced") {
			phases.set(check.name, "running");
			commands.push({ type: "start", check });
			slots -= 1;
		}
	}
	const done = state.run.every((check) => {
		const phase = phases.get(check.name);
		return phase === "passed" || phase === "failed" || phase === "blocked";
	});
	return { state: { ...state, phases, done }, commands, done };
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
		return advance(state, phases);
	}
	if (event.type === "finished" && state.phases.get(event.name) === "running") {
		const phases = new Map(state.phases);
		phases.set(event.name, event.passed ? "passed" : "failed");
		return advance(state, phases);
	}
	return { state, commands: [], done: false };
}
