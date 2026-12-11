import { expect, test } from "vitest";
import { ConfigSchema } from "../src/checks/config.js";
import { planRun } from "../src/checks/plan.js";
import {
	type Event,
	resolveJobs,
	start,
	step,
} from "../src/checks/schedule.js";

test("resolveJobs: --jobs wins, then the config, else unlimited", () => {
	expect(resolveJobs(undefined, undefined)).toBe(Number.POSITIVE_INFINITY);
	expect(resolveJobs(3, undefined)).toBe(3);
	expect(resolveJobs(undefined, 2)).toBe(2);
	expect(resolveJobs(3, 2)).toBe(3);
});

function checks(graph: Record<string, string[]>) {
	return ConfigSchema.parse({
		checks: Object.entries(graph).map(([name, depends_on]) => ({
			name,
			command: `echo ${name}`,
			depends_on,
		})),
	}).checks;
}

const announced = (name: string): Event => ({ type: "announced", name });
const finished = (name: string, passed: boolean): Event => ({
	type: "finished",
	name,
	passed,
});
const announce = (name: string) => ({ type: "announce", name });
const run = (name: string) => ({ type: "start", name });
const block = (name: string, ...on: string[]) => ({ type: "block", name, on });

function expectCommands(
	turn: ReturnType<typeof step>,
	...expected: ReturnType<typeof announce | typeof run | typeof block>[]
) {
	expect(
		turn.commands.map((command) => {
			const { check, ...action } = command;
			return { ...action, name: check.name };
		}),
	).toEqual(expected);
}

test("an empty Run is done immediately", () => {
	const turn = start([], Number.POSITIVE_INFINITY);

	expectCommands(turn);
	expect(turn.done).toBe(true);
});

test("independent Checks announce in config order and run in parallel by default", () => {
	let turn = start(checks({ lint: [], build: [] }), Number.POSITIVE_INFINITY);
	expectCommands(turn, announce("lint"), announce("build"));

	turn = step(turn.state, announced("build"));
	expectCommands(turn);

	turn = step(turn.state, announced("lint"));
	expectCommands(turn, run("lint"), run("build"));

	turn = step(turn.state, finished("build", true));
	expect(turn.done).toBe(false);

	turn = step(turn.state, finished("lint", true));
	expectCommands(turn);
	expect(turn.done).toBe(true);
});

test("jobs 1 queues an announced Check while a dependency is running", () => {
	let turn = start(checks({ dependent: ["base"], base: [], other: [] }), 1);
	expectCommands(turn, announce("base"), announce("other"));

	turn = step(turn.state, announced("base"));
	expectCommands(turn, run("base"));

	turn = step(turn.state, announced("other"));
	expectCommands(turn);

	turn = step(turn.state, finished("base", true));
	expectCommands(turn, announce("dependent"));

	turn = step(turn.state, announced("dependent"));
	expectCommands(turn, run("dependent"));

	turn = step(turn.state, finished("dependent", true));
	expectCommands(turn, run("other"));

	turn = step(turn.state, finished("other", true));
	expect(turn.done).toBe(true);
});

test("a diamond's join waits for both branches to pass", () => {
	let turn = start(
		checks({
			publish: ["web", "api"],
			web: ["build"],
			api: ["build"],
			build: [],
		}),
		2,
	);
	expectCommands(turn, announce("build"));

	turn = step(turn.state, announced("build"));
	expectCommands(turn, run("build"));

	turn = step(turn.state, finished("build", true));
	expectCommands(turn, announce("web"), announce("api"));

	turn = step(turn.state, announced("web"));
	expectCommands(turn, run("web"));

	turn = step(turn.state, announced("api"));
	expectCommands(turn, run("api"));

	turn = step(turn.state, finished("api", true));
	expectCommands(turn);

	turn = step(turn.state, finished("web", true));
	expectCommands(turn, announce("publish"));

	turn = step(turn.state, announced("publish"));
	expectCommands(turn, run("publish"));

	turn = step(turn.state, finished("publish", true));
	expect(turn.done).toBe(true);
});

test("blocking names all failed direct dependencies in depends_on order and propagates", () => {
	let turn = start(
		checks({
			deploy: ["package"],
			package: ["test", "lint", "build"],
			build: [],
			lint: [],
			test: [],
		}),
		Number.POSITIVE_INFINITY,
	);

	turn = step(turn.state, announced("build"));
	turn = step(turn.state, announced("lint"));
	turn = step(turn.state, announced("test"));

	turn = step(turn.state, finished("lint", false));
	expectCommands(turn);
	expect(turn.done).toBe(false);

	turn = step(turn.state, finished("build", false));
	expectCommands(turn);

	turn = step(turn.state, finished("test", true));
	expectCommands(
		turn,
		block("package", "lint", "build"),
		block("deploy", "package"),
	);
	expect(turn.done).toBe(true);
});

test("a path-skipped Check stays skipped after its dependency fails", () => {
	const config = ConfigSchema.parse({
		checks: [
			{ name: "build", command: "build" },
			{
				name: "docs",
				command: "docs",
				depends_on: ["build"],
				run_if_changed: ["docs/**"],
			},
		],
	});
	const plan = planRun(config.checks, {
		force: false,
		passed: new Set(),
		changed: ["src/main.ts"],
	});

	let turn = start(plan.run, Number.POSITIVE_INFINITY);
	expectCommands(turn, announce("build"));

	turn = step(turn.state, announced("build"));
	expectCommands(turn, run("build"));

	turn = step(turn.state, finished("build", false));
	expectCommands(turn);
	expect(turn.done).toBe(true);
	expect(
		plan.skipped.map(({ check, status }) => ({ name: check.name, status })),
	).toEqual([{ name: "docs", status: "skipped" }]);
});

test("a Check that becomes ready during another pending post announces and starts once", () => {
	let turn = start(
		checks({ dependent: ["base"], base: [], later: [] }),
		Number.POSITIVE_INFINITY,
	);
	expectCommands(turn, announce("base"), announce("later"));

	turn = step(turn.state, announced("base"));
	expectCommands(turn, run("base"));

	turn = step(turn.state, finished("base", true));
	expectCommands(turn, announce("dependent"));

	turn = step(turn.state, announced("later"));
	expectCommands(turn);

	turn = step(turn.state, announced("dependent"));
	expectCommands(turn, run("dependent"), run("later"));

	turn = step(turn.state, finished("later", true));
	expectCommands(turn);

	turn = step(turn.state, finished("dependent", true));
	expectCommands(turn);
	expect(turn.done).toBe(true);
});

test("an interruption stops starts and announcements even as work settles", () => {
	let turn = start(
		checks({ base: [], later: [], dependent: ["base"] }),
		Number.POSITIVE_INFINITY,
	);

	expectCommands(turn, announce("base"), announce("later"));
	turn = step(turn.state, announced("base"));
	expectCommands(turn, run("base"));

	turn = step(turn.state, { type: "interrupted" });
	expectCommands(turn);
	expect(turn.done).toBe(true);

	turn = step(turn.state, announced("later"));
	expectCommands(turn);

	turn = step(turn.state, finished("base", true));
	expectCommands(turn);
	expect(turn.done).toBe(true);
});
