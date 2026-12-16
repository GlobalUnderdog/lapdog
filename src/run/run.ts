import { join, relative } from "node:path";
import type { Attachment } from "../core/attachment.js";
import type { RunPorts } from "../core/ports.js";
import {
	interruptedStatus,
	pendingStatus,
	statusContext,
} from "../core/status.js";
import { dirtyTreeMessage } from "../lib/git.js";
import {
	comparison,
	completedRecord,
	type Request,
	resultPost,
	reusedSummary,
	summary,
} from "./outcome.js";
import { latestRecord, type RunRecord } from "./store.js";

export type Options = {
	status?: boolean;
	timeout?: number;
	force?: boolean;
	commit?: string;
	noUpload?: boolean;
};

function sameCommand(
	left: Request["command"],
	right: Request["command"],
): boolean {
	return (
		left.cwd === right.cwd &&
		left.argv.length === right.argv.length &&
		left.argv.every((arg, index) => arg === right.argv[index])
	);
}

async function postResult(ports: RunPorts, record: RunRecord) {
	await ports.postStatus(resultPost(record), record.commit);
	ports.log(
		`posted 1 Commit Status to ${await ports.repo()} ${record.commit.slice(0, 7)}`,
	);
}

export async function run(
	ports: RunPorts,
	name: string,
	argv: string[],
	options: Options,
): Promise<RunRecord> {
	const head = await ports.commit("HEAD");
	const commit =
		options.commit === undefined ? head : await ports.commit(options.commit);
	if (commit === head) {
		const dirty = await ports.status(ports.root);
		if (dirty) throw new Error(dirtyTreeMessage(dirty, "run"));
	}
	ports.signal.throwIfAborted();
	const previous = latestRecord(ports.store, commit, name);
	const given =
		argv.length > 0
			? { argv, cwd: relative(ports.root, ports.cwd) || "." }
			: undefined;
	const command = given ?? previous?.record.command;
	if (!command)
		throw new Error(
			`no run "${name}" at ${commit.slice(0, 7)}; pass the command after --`,
		);
	if (
		previous &&
		!options.force &&
		(!given || sameCommand(given, previous.record.command))
	) {
		const { id, record } = previous;
		ports.log(reusedSummary(record, id, ports.now()));
		if (options.status) {
			const post = resultPost(record);
			const latest = (await ports.statuses(commit)).get(post.context);
			ports.signal.throwIfAborted();
			if (
				latest?.state !== post.state ||
				latest.description !== post.description
			)
				await postResult(ports, record);
		}
		return record;
	}

	const request = { name, commit, command };
	const record =
		commit === head
			? await recordRun(ports, ports.root, request, options)
			: await detachedRun(ports, request, options);
	if (previous && options.force)
		ports.log(comparison(previous.id, previous.record, record));
	return record;
}

async function detachedRun(
	ports: RunPorts,
	request: Request,
	options: Options,
) {
	const dir = ports.temporary("lapdog-run-");
	try {
		ports.log(
			`running ${request.name} at ${request.commit.slice(0, 7)} in ${dir.path}`,
		);
		await ports.add(ports.root, dir.path, request.commit);
		try {
			return await recordRun(ports, dir.path, request, options);
		} finally {
			await ports.remove(ports.root, dir.path);
		}
	} finally {
		dir.remove();
	}
}

async function recordRun(
	ports: RunPorts,
	root: string,
	request: Request,
	options: Options,
) {
	const { name, commit, command } = request;
	const statusName = `run/${name}`;
	const { signal } = ports;
	signal.throwIfAborted();
	if (options.status) await ports.postStatus(pendingStatus(statusName), commit);
	let record: RunRecord;
	let id: string;
	let files: Attachment[];
	try {
		signal.throwIfAborted();
		const start = ports.now();
		const executed = await ports.execute(
			command.argv,
			join(root, command.cwd),
			root,
			options.timeout,
		);
		files = executed.files;
		signal.throwIfAborted();
		record = completedRecord(request, start, ports.now(), executed.exitCode);
		id = ports.store.write(record, files);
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
	if (options.status) await postResult(ports, record);
	const outputLog = files.find((file) => file.name === "output.log")?.bytes;
	await ports.upload?.({
		localId: id,
		record,
		log: outputLog,
		noUpload: options.noUpload,
	});
	return record;
}
