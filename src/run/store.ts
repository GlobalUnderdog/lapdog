import type { RecordStore } from "../core/ports.js";
import { type RunRecord, runRecord } from "../core/run-record.js";

export { type RunRecord, runRecord };
export function latestRecord(store: RecordStore, commit: string, name: string) {
	const previous = store.latest(commit, name);
	return (
		previous && { id: previous.id, record: runRecord.parse(previous.record) }
	);
}
