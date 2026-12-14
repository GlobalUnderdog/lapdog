import type { RunPorts } from "../core/ports.js";
import { comparison } from "./outcome.js";
import { type Options, run } from "./run.js";
import { load } from "./store.js";

export async function rerun(ports: RunPorts, prefix: string, options: Options) {
	const { id, record } = load(ports.store, prefix);
	const { command, commit, name } = record;
	if (!record.cleanTree)
		ports.log(
			"warning: original run had uncommitted changes. Rerunning only committed files.",
		);
	const dir = ports.temporary("lapdog-rerun-");
	try {
		ports.log(`rerunning ${name} at ${commit.slice(0, 7)} in ${dir.path}`);
		await ports.add(ports.root, dir.path, commit);
		try {
			const result = await run(
				ports,
				dir.path,
				{ command, commit, name, rerunOf: id },
				options,
			);
			ports.log(comparison(id, record, result));
			return result;
		} finally {
			await ports.remove(ports.root, dir.path);
		}
	} finally {
		dir.remove();
	}
}
