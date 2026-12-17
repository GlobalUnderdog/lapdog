// Pure rules for `lapdog init`: which scripts become Checks and what lapdog.yml says.
import YAML from "yaml";

export type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

export type PlannedCheck = {
	name: string;
	command: string;
	depends_on: string[];
};

/** Scripts that only verify. Others (dev, deploy, release) must not run on every push. */
const CHECK_SCRIPTS = [
	"lint",
	"format:check",
	"typecheck",
	"type-check",
	"check",
	"test",
	"test:unit",
	"test:integration",
	"build",
	"test:e2e",
	"e2e",
	"verify",
];

const LOCKFILES: [string, PackageManager][] = [
	["pnpm-lock.yaml", "pnpm"],
	["bun.lock", "bun"],
	["bun.lockb", "bun"],
	["yarn.lock", "yarn"],
];

export function packageManager(
	declared: unknown,
	files: ReadonlySet<string>,
): PackageManager {
	const name = typeof declared === "string" ? declared.split("@")[0] : "";
	if (name === "npm" || name === "pnpm" || name === "yarn" || name === "bun") {
		return name;
	}
	return LOCKFILES.find(([file]) => files.has(file))?.[1] ?? "npm";
}

/** Check names cannot contain ":". */
function checkName(script: string): string {
	return script.replaceAll(":", "-");
}

/** The script a line such as `pnpm lint` or `npm run test:e2e` runs, if any. */
function invokedScript(line: string): string | undefined {
	return /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?([A-Za-z0-9:._-]+)$/.exec(
		line.trim(),
	)?.[1];
}

export function planChecks(
	scripts: Record<string, unknown>,
	manager: PackageManager,
): PlannedCheck[] {
	const chosen = CHECK_SCRIPTS.filter((name) => {
		const body = scripts[name];
		return typeof body === "string" && !body.includes("no test specified");
	});
	const earlier = new Set<string>();
	const runs = (script: string) =>
		String(scripts[script])
			.split(/&&|\|\||;/)
			.flatMap((part) => invokedScript(part) ?? []);
	// A script that runs another waits for it; callers come last, so no cycles.
	const depth = (script: string, seen: Set<string>): number =>
		seen.has(script)
			? 0
			: Math.max(
					0,
					...runs(script)
						.filter((other) => chosen.includes(other))
						.map((other) => 1 + depth(other, new Set([...seen, script]))),
				);
	// A script that only runs other Checks would repeat all their work.
	const aggregate = (script: string) =>
		String(scripts[script])
			.split("&&")
			.every((part) => chosen.includes(invokedScript(part) ?? ""));
	const ordered = chosen
		.filter((script) => !aggregate(script))
		.map((script) => ({ script, depth: depth(script, new Set()) }))
		.sort((a, b) => a.depth - b.depth);
	return ordered.map(({ script }) => {
		const depends_on = runs(script)
			.filter((other) => earlier.has(other))
			.map(checkName);
		earlier.add(script);
		return {
			name: checkName(script),
			command: `${manager} run ${script}`,
			depends_on: [...new Set(depends_on)],
		};
	});
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function runsOnChanges(on: unknown): boolean {
	const events = isRecord(on) ? Object.keys(on) : [on].flat();
	return events.includes("pull_request") || events.includes("push");
}

/** Every `run:` line of the workflows that run on a push or pull request. */
export function workflowCommands(workflows: string[]): string[] {
	const lines = workflows.flatMap((text) => {
		let doc: unknown;
		try {
			doc = YAML.parse(text);
		} catch {
			return [];
		}
		if (!(isRecord(doc) && isRecord(doc.jobs) && runsOnChanges(doc.on))) {
			return [];
		}
		return Object.values(doc.jobs).flatMap((job) => {
			const steps = isRecord(job) && Array.isArray(job.steps) ? job.steps : [];
			return steps.flatMap((step) =>
				isRecord(step) && typeof step.run === "string"
					? step.run.split("\n")
					: [],
			);
		});
	});
	return [...new Set(lines.map((line) => line.trim()))].filter(
		(line) => line !== "" && !line.startsWith("#"),
	);
}

const INSTALL = /^(?:npm (?:ci|i|install)|(?:pnpm|yarn|bun) (?:i|install))\b/;

export function uncovered(
	commands: string[],
	checks: PlannedCheck[],
): string[] {
	const covered = new Set(checks.map((check) => check.command.split(" ")[2]));
	return commands.filter((line) => {
		const script = invokedScript(line);
		return !(INSTALL.test(line) || (script && covered.has(script)));
	});
}

export function renderConfig(
	checks: PlannedCheck[],
	missing: string[],
): string {
	const body = YAML.stringify({
		timeout: 600,
		checks: checks.map(({ name, command, depends_on }) =>
			depends_on.length > 0 ? { name, command, depends_on } : { name, command },
		),
	});
	const notes =
		missing.length > 0
			? `\n# Workflow commands that no Check covers:\n${missing.map((line) => `#   ${line}`).join("\n")}\n`
			: "";
	return `# Checks that \`lapdog checks\` runs on each commit. Written by \`lapdog init\`.\n${body}${notes}`;
}
