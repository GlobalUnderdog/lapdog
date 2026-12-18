import { RunRecordSchema } from "../core/records.js";
export async function latestRecord(store, commit, name) {
    const previous = await store.latestRun(commit, name);
    return (previous && {
        id: previous.id,
        record: RunRecordSchema.parse(previous.record),
    });
}
