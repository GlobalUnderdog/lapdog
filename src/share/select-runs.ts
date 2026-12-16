import { ShaSchema } from "../cloud/contract.js";
import type { RunRecord } from "../core/run-record.js";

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
): { selected: T[]; skippedSha256: T[] } {
	const newestByName = new Map<string, T>();
	const skippedSha256: T[] = [];
	for (const entry of localRuns) {
		if (!ShaSchema.safeParse(entry.record.commit).success) {
			skippedSha256.push(entry);
			continue;
		}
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
	return { selected, skippedSha256 };
}

export function formatUploadSummary({
	checks,
	screens,
	runs,
	short,
}: {
	checks: number;
	screens: boolean;
	runs: number;
	short: string;
}): string {
	const parts: string[] = [];
	if (checks > 0) {
		parts.push(`${checks} Check log${checks === 1 ? "" : "s"}`);
	}
	if (screens) {
		parts.push("1 screens comparison");
	}
	if (runs > 0) {
		parts.push(`${runs} run${runs === 1 ? "" : "s"}`);
	}
	const joined =
		parts.length <= 1
			? (parts[0] ?? "")
			: `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
	return `uploading ${joined} for ${short}`;
}
