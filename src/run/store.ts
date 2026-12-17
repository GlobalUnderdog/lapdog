import { type RunRecord, runRecord } from "../core/run-record.js";
import type { Store } from "../core/store.js";

export { type RunRecord, runRecord };
export async function latestRecord(store: Store, commit: string, name: string) {
	const previous = await store.latestRun(commit, name);
	return (
		previous && { id: previous.id, record: runRecord.parse(previous.record) }
	);
}
