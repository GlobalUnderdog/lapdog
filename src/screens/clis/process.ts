import process from "node:process";
import { promisify } from "node:util";
import { exec, spawnSync } from "../../lib/clis/process.js";

const executeShell = promisify(exec);

export function runNodeCli(args: string[]) {
	return spawnSync(process.execPath, args, { stdio: "inherit" });
}

export async function runStorybookCommand(
	command: string,
	cwd: string,
): Promise<void> {
	await executeShell(command, { cwd, maxBuffer: 16 * 1024 * 1024 });
}
