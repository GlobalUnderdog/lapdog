import type { RunRecord } from "./records.js";

export interface LocalRunCandidate {
	id: string;
	record: RunRecord;
	path?: string;
}

export interface PresentRunRef {
	name: string;
	localId: string;
}

export function selectRunsToUpload<T extends LocalRunCandidate>(
	localRuns: readonly T[],
	presentRuns: readonly PresentRunRef[],
): T[] {
	const newestByName = new Map<string, T>();
	for (const entry of localRuns) {
		const prev = newestByName.get(entry.record.name);
		if (!prev) {
			newestByName.set(entry.record.name, entry);
			continue;
		}
		const prevTime = Date.parse(prev.record.startedAt);
		const nextTime = Date.parse(entry.record.startedAt);
		if (nextTime > prevTime || (nextTime === prevTime && entry.id > prev.id)) {
			newestByName.set(entry.record.name, entry);
		}
	}

	const presentByName = new Map(presentRuns.map((r) => [r.name, r.localId]));
	const selected: T[] = [];
	for (const [name, entry] of [...newestByName.entries()].sort(([a], [b]) =>
		a.localeCompare(b),
	)) {
		if (presentByName.get(name) === entry.id) {
			continue;
		}
		selected.push(entry);
	}
	return selected;
}
