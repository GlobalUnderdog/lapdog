import picomatch from "picomatch";
import {
	type LatestStatus,
	parseFinalStatus,
	statusContext,
} from "../core/status.js";
import type { Check } from "../lib/check-config.js";
import type { Result } from "./checks.js";

export type Plan = {
	selected: Check[];
	run: Check[];
	skipped: Result[];
};

type PlanOptions = {
	only?: readonly string[];
	force: boolean;
	latest: ReadonlyMap<string, LatestStatus>;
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

	const { changed, force, latest } = options;
	const previous = (name: string) => {
		const stored = latest.get(statusContext(name));
		const outcome = stored && parseFinalStatus(stored);
		return stored && outcome ? { stored, outcome } : undefined;
	};
	const pathSkipped = (check: Check) =>
		check.run_if_changed &&
		changed !== undefined &&
		!matchesChangedPath(check.run_if_changed, changed);

	const skipped = new Map<string, Result>();
	const blockedCandidates = new Map<Check, BlockedCandidate>();
	const seeds = new Set<string>();
	for (const check of selected) {
		const prior = previous(check.name);
		const blockers =
			prior?.outcome.status === "blocked" ? prior.outcome.blockedOn : undefined;
		const filtered = pathSkipped(check) ?? false;
		const stillBlocked = blockers?.every((name) => {
			const status = previous(name)?.outcome.status;
			return status === "failed" || status === "blocked";
		});

		if (
			prior &&
			((!force && (!blockers || stillBlocked)) ||
				(filtered && prior.outcome.status === "path-skipped"))
		) {
			skipped.set(check.name, { check, status: "reused", ...prior });
			if (blockers)
				blockedCandidates.set(check, { dependencies: blockers, filtered });
		} else if (filtered) {
			skipped.set(check.name, { check, status: "path-skipped", duration: 0 });
		} else {
			seeds.add(check.name);
		}
	}

	const mustRun = resolveRunSet(byName, seeds, blockedCandidates, skipped);
	return {
		selected,
		run: selected.filter((check) => mustRun.has(check.name)),
		skipped: [...skipped.values()].filter(
			({ check }) => !mustRun.has(check.name),
		),
	};
}

type BlockedCandidate = { dependencies: string[]; filtered: boolean };

function resolveRunSet(
	byName: ReadonlyMap<string, Check>,
	seeds: Iterable<string>,
	blockedCandidates: Map<Check, BlockedCandidate>,
	skipped: Map<string, Result>,
): Set<string> {
	// Required dependencies run because their output may be missing locally.
	let mustRun = dependencyClosure(byName, seeds);
	// A dependency added by the closure can invalidate another blocked result.
	for (;;) {
		const additional: string[] = [];
		for (const [check, { dependencies, filtered }] of blockedCandidates) {
			if (
				mustRun.has(check.name) ||
				!dependencies.some((dep) => mustRun.has(dep))
			)
				continue;
			blockedCandidates.delete(check);
			if (filtered) {
				skipped.set(check.name, { check, status: "path-skipped", duration: 0 });
			} else {
				additional.push(check.name);
			}
		}
		if (additional.length === 0) return mustRun;
		mustRun = dependencyClosure(byName, [...mustRun, ...additional]);
	}
}
