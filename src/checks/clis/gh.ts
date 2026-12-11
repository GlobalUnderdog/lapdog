import { command } from "./process.js";

export async function checkAuth(): Promise<void> {
	await command(["gh", "auth", "token"]);
}

export async function checkCommit(repo: string, sha: string): Promise<void> {
	await command(["gh", "api", `repos/${repo}/commits/${sha}`]);
}

export async function getCommitStatuses(
	repo: string,
	sha: string,
): Promise<unknown> {
	const { stdout } = await command([
		"gh",
		"api",
		`repos/${repo}/commits/${sha}/status?per_page=100`,
	]);
	return JSON.parse(stdout);
}

export async function createCommitStatus(
	repo: string,
	sha: string,
	{
		state,
		context,
		description,
	}: { state: string; context: string; description: string },
	timeout: number,
): Promise<void> {
	await command(
		[
			"gh",
			"api",
			`repos/${repo}/statuses/${sha}`,
			"-f",
			`state=${state}`,
			"-f",
			`context=${context}`,
			"-f",
			`description=${description}`,
		],
		process.cwd(),
		timeout,
	);
}
