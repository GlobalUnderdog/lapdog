// Subcommand adapters, release scripts, and integration tests use these primitives.
export {
	type ChildProcess,
	exec,
	execFile,
	execFileSync,
	execSync,
	spawn,
	spawnSync,
} from "node:child_process";
