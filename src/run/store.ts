import { type RunRecord, RunRecordSchema } from "../core/records.js";
import type { Store } from "../core/store.js";

export type { RunRecord };
export async function latestRecord(store: Store, commit: string, name: string) {
	const previous = await store.latestRun(commit, name);
	return (
		previous && {
			id: previous.id,
			record: RunRecordSchema.parse(previous.record),
		}
	);
}
