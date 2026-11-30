import picomatch from "picomatch";
import type { Result } from "./checks.js";
import type { Check } from "./config.js";

export type Plan = {
	selected: Check[];
	run: Check[];
	skipped: Result[];
};

type PlanOptions = {
	only?: readonly string[];
	force: boolean;
	passed: ReadonlySet<string>;
	changed: readonly string[] | undefined;
};

function dependencyClosure(
	byName: ReadonlyMap<string, Check>,
	seeds: Iterable<string>,
): Set<string> {
	const names = new Set(seeds);
	const queue = [...names];
	for (const name of queue) {
		for (const dependency of byName.get(name)?.depends_on ?? []) {
			if (names.has(dependency)) continue;
			names.add(dependency);
			queue.push(dependency);
		}
	}
	return names;
}

function matchesChangedPath(
	patterns: string[],
	files: readonly string[],
): boolean {
	return files.some((file) => {
		let included = false;
		for (const pattern of patterns) {
			const negative = pattern.startsWith("!");
			const matcher = picomatch(negative ? pattern.slice(1) : pattern, {
				// Changed paths such as .github/** or src/.env must match too.
				dot: true,
			});
			if (matcher(file)) included = !negative;
		}
		return included;
	});
}

export function planRun(checks: Check[], options: PlanOptions): Plan {
	const byName = new Map(checks.map((check) => [check.name, check]));
	// --only selects the named Checks and their transitive dependencies.
	const selection = options.only && dependencyClosure(byName, options.only);
	const selected = selection
		? checks.filter((check) => selection.has(check.name))
		: checks;

	const { changed, force, passed } = options;
	const skipReasons = new Map<
		string,
		"already passed" | "no matching changes"
	>();
	// A previous pass takes precedence over a path mismatch.
	const eligible = selected.filter((check) => {
		if (!force && passed.has(`local-ci/${check.name}`)) {
			skipReasons.set(check.name, "already passed");
			return false;
		}
		if (
			check.run_if_changed &&
			changed !== undefined &&
			!matchesChangedPath(check.run_if_changed, changed)
		) {
			skipReasons.set(check.name, "no matching changes");
			return false;
		}
		return true;
	});

	// Required dependencies run because their output may be missing locally.
	const mustRun = dependencyClosure(
		byName,
		eligible.map((check) => check.name),
	);
	// Only scheduled Checks can be blocked by a dependency failure.
	return {
		selected,
		run: selected.filter((check) => mustRun.has(check.name)),
		skipped: selected
			.filter((check) => !mustRun.has(check.name))
			.map((check) => ({
				check,
				status: "skipped",
				duration: 0,
				pathSkipped: skipReasons.get(check.name) === "no matching changes",
			})),
	};
}
