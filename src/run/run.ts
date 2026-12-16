import { join } from "node:path";
import type { RunPorts } from "../core/ports.js";
import {
	interruptedStatus,
	pendingStatus,
	statusContext,
} from "../core/status.js";
import {
	completedRecord,
	type Request,
	resultPost,
	summary,
} from "./outcome.js";
import type { RunRecord } from "./store.js";

export type Options = { status?: boolean; timeout?: number };
export async function run(
	ports: Pick<
		RunPorts,
		| "now"
		| "signal"
		| "status"
		| "execute"
		| "store"
		| "postStatus"
		| "repo"
		| "log"
	>,
	root: string,
	request: Request,
	options: Options,
) {
	const { name, commit, command } = request;
	const cleanTree = !(await ports.status(root));
	if (options.status && !cleanTree)
		throw new Error("--status requires a clean tree");
	const statusName = `run/${name}`;
	const { signal } = ports;
	signal.throwIfAborted();
	if (options.status) await ports.postStatus(pendingStatus(statusName), commit);
	let record: RunRecord;
	try {
		signal.throwIfAborted();
		const start = ports.now();
		const { exitCode, files } = await ports.execute(
			command.argv,
			join(root, command.cwd),
			root,
			options.timeout,
		);
		signal.throwIfAborted();
		record = completedRecord(request, cleanTree, start, ports.now(), exitCode);
		const id = ports.store.write(record, files);
		ports.log(summary(record, id));
	} catch (error) {
		if (options.status)
			await ports.postStatus(
				signal.aborted
					? interruptedStatus(statusName)
					: {
							context: statusContext(statusName),
							state: "error",
							description: "could not record command",
						},
				commit,
			);
		throw error;
	}
	if (options.status) {
		await ports.postStatus(resultPost(record), commit);
		ports.log(
			`posted 1 Commit Status to ${await ports.repo()} ${commit.slice(0, 7)}`,
		);
	}
	return record;
}
