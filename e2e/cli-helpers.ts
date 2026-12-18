import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const BIN = join(process.cwd(), "bin/lapdog.js");
export const REAL_GIT = execFileSync("which", ["git"], {
	encoding: "utf8",
}).trim();

// Every Run in these tests takes a lock; a per-repo lock path keeps Runs
// from waiting on each other (or on a real ~/.cache/lapdog.lock) unless
// a test passes its own LAPDOG_LOCK.
export type Repo = {
	dir: string;
	remote: string;
	sha: string;
	fakeBin: string;
	lock: string;
};

export function git(args: string[], cwd: string, env?: NodeJS.ProcessEnv) {
	return execFileSync("git", args, {
		cwd,
		env: { ...process.env, ...env },
		encoding: "utf8",
	}).trim();
}

// All credential-like values in this fake GitHub CLI are test fixtures.
export async function fakeGh() {
	const fakeBin = await mkdtemp(join(tmpdir(), "lapdog-gh-"));
	await writeFile(
		join(fakeBin, "gh"),
		`#!/bin/sh
if [ -n "${"${GH_ENV_LOG:-}"}" ]; then printf '%s|%s\n' "$GIT_TERMINAL_PROMPT" "$GIT_ASKPASS" >> "$GH_ENV_LOG"; fi
if [ "$1" = auth ] && [ "$2" = token ]; then
  [ "${"${GH_NO_TOKEN:-0}"}" = 1 ] && exit 1
  echo token
  exit 0
fi
if [ "$1" = api ]; then
  case "$*" in *" -f "*) ;; *) [ -n "${"${GH_API_LOG:-}"}" ] && printf '%s\n' "$2" >> "${"${GH_API_LOG}"}";; esac
  case "$2" in
    */commits/*) [ "${"${GH_COMMIT_MISSING:-0}"}" = 1 ] && exit 1; echo '{}'; exit 0 ;;
    */statuses/*)
      case "$*" in *" -f "*) [ -n "${"${GH_POST_LOG:-}"}" ] && printf '%s\n' "$*" >> "${"${GH_POST_LOG}"}"; [ -n "${"${GH_POST_DELAY:-}"}" ] && sleep "${"${GH_POST_DELAY}"}"; case "$*" in *"state=pending"*) [ -n "${"${GH_PENDING_DELAY:-}"}" ] && sleep "${"${GH_PENDING_DELAY}"}";; esac; case "$*" in *"state=error"*) [ -n "${"${GH_ERROR_DELAY:-}"}" ] && { sleep "${"${GH_ERROR_DELAY}"}" & echo $! >> "${"${GH_DELAY_PIDS:-/dev/null}"}"; wait; };; esac; [ "${"${GH_POST_FAIL:-0}"}" = 1 ] && exit 1; case "$*" in *"state=pending"*) [ "${"${GH_PENDING_FAIL:-0}"}" = 1 ] && exit 1;; esac; case "$*" in *"${"${GH_FAIL_CONTEXT:-__never__}"}"*) exit 1;; esac; [ -n "${"${GH_APPLY_LOG:-}"}" ] && printf '%s\n' "$*" >> "${"${GH_APPLY_LOG}"}"; echo '{}'; exit 0;; esac
      exit 1 ;;
  esac
fi
exit 1
`,
	);
	await chmod(join(fakeBin, "gh"), 0o755);
	return fakeBin;
}

export async function makeRepo(
	config = "checks:\n  - name: unit\n    command: echo ok\n",
	branch = "feature/login",
): Promise<Repo> {
	const dir = await mkdtemp(join(tmpdir(), "lapdog-run-"));
	const remote = join(
		await mkdtemp(join(tmpdir(), "lapdog-remote-")),
		"remote.git",
	);
	execFileSync("git", ["init", "-q", "--bare", remote]);
	execFileSync("git", ["init", "-q", "-b", branch, dir]);
	git(["config", "user.email", "test@example.com"], dir);
	git(["config", "user.name", "Test"], dir);
	await writeFile(join(dir, "lapdog.yml"), config);
	await writeFile(join(dir, "tracked.txt"), "tracked\n");
	git(["add", "."], dir);
	git(["commit", "-qm", "initial"], dir);
	const origin = "https://github.com/example/lapdog-test.git";
	git(["remote", "add", "origin", origin], dir);
	git(["config", `url.${remote}.insteadOf`, origin], dir);
	const fakeBin = await fakeGh();
	return {
		dir,
		remote,
		sha: git(["rev-parse", "HEAD"], dir),
		fakeBin,
		lock: join(fakeBin, "run.lock"),
	};
}

export function runChecks(
	repo: Repo,
	args: string[] = [],
	env: NodeJS.ProcessEnv = {},
) {
	return runCli(repo, ["checks", ...args], env);
}

export function runCli(
	repo: Repo,
	args: string[],
	env: NodeJS.ProcessEnv = {},
) {
	const path = `${repo.fakeBin}:${process.env.PATH}`;
	return spawnSync(process.execPath, [BIN, ...args], {
		cwd: repo.dir,
		env: { ...process.env, PATH: path, LAPDOG_LOCK: repo.lock, ...env },
		encoding: "utf8",
		timeout: 15000,
	});
}

export async function installGitShim(
	repo: Repo,
	mode:
		| "record-push"
		| "record-env"
		| "trace-push"
		| "slow-push"
		| "block-git"
		| "count-slug",
) {
	const shim = join(repo.fakeBin, "git");
	const body =
		mode === "record-push"
			? `#!/bin/sh
[ "$1" = push ] && { echo push >> "$NO_PUSH_LOG"; exit 99; }
exec ${REAL_GIT} "$@"
`
			: mode === "trace-push"
				? `#!/bin/sh
[ "$1" = push ] && echo PUSH >> "$TRACE"
exec ${REAL_GIT} "$@"
`
				: mode === "slow-push"
					? `#!/bin/sh
if [ "$1" = push ]; then
  echo $$ >> "$SLOW_PUSH_PID"
  exec sleep 30
fi
exec ${REAL_GIT} "$@"
`
					: mode === "block-git"
						? `#!/bin/sh
case "$*" in *"${"${BLOCK_GIT_ARGS:-__never__}"}"*)
  echo $$ >> "$BLOCKED_GIT_PID"
  if [ -n "${"${BLOCK_GIT_HOLD:-}"}" ]; then
    setsid sleep 30 &
    echo $! >> "${"${HELD_PID:-/dev/null}"}"
  fi
  exec sleep 30;;
esac
exec ${REAL_GIT} "$@"
`
						: mode === "count-slug"
							? `#!/bin/sh
if [ "$1" = config ] && [ "$3" = remote.origin.url ]; then
  echo slug >> "$SLUG_LOG"
  [ "${"${SLUG_FAIL:-0}"}" = 1 ] && exit 1
fi
exec ${REAL_GIT} "$@"
`
							: `#!/bin/sh
printf '%s|%s\n' "$GIT_TERMINAL_PROMPT" "$GIT_ASKPASS" >> "$GIT_ENV_LOG"
exec ${REAL_GIT} "$@"
`;
	await writeFile(shim, body);
	await chmod(shim, 0o755);
	return shim;
}

// Reads the last pid a shim appended to a pid file, for exact cleanup.
export const lastPidIn = async (path: string): Promise<number | undefined> => {
	const pid = Number(
		(await readIfPresent(path)).split("\n").filter(Boolean).at(-1),
	);
	return Number.isInteger(pid) && pid > 0 ? pid : undefined;
};

export const deadPid = (pid: number) => {
	try {
		process.kill(pid, 0);
		return false;
	} catch {
		return true;
	}
};

export function allOutput(result: ReturnType<typeof runCli>) {
	return `${result.stdout}${result.stderr}`;
}

export const sleep = (ms: number) =>
	new Promise((resolve) => setTimeout(resolve, ms));

export async function waitUntil(check: () => Promise<boolean>, ms = 10000) {
	const deadline = Date.now() + ms;
	while (Date.now() < deadline) {
		if (await check()) return;
		await sleep(100);
	}
	throw new Error("condition not met before timeout");
}

export const readIfPresent = (path: string) =>
	readFile(path, "utf8").catch(() => "");

// Spawns the Runner asynchronously so a test can signal it mid-Run.
export function spawnChecks(
	repo: Repo,
	args: string[] = [],
	env: NodeJS.ProcessEnv = {},
) {
	const child = spawn(process.execPath, [BIN, "checks", ...args], {
		cwd: repo.dir,
		env: {
			...process.env,
			PATH: `${repo.fakeBin}:${process.env.PATH}`,
			LAPDOG_LOCK: repo.lock,
			...env,
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	let output = "";
	child.stdout?.on("data", (data) => {
		output += data;
	});
	child.stderr?.on("data", (data) => {
		output += data;
	});
	const exited = new Promise<number | null>((resolve) => {
		child.on("close", (code) => resolve(code));
	});
	return { child, exited, output: () => output };
}
