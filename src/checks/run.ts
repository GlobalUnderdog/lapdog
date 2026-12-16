import { appendFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { uploadRun } from "../cloud/upload.js";
import type { Ports } from "../core/ports.js";
import {
	pendingStatus,
	type StatusPost,
	statusContext,
} from "../core/status.js";
import { type Check, loadChecks } from "../lib/check-config.js";
import { checkAuth, checkCommit } from "../lib/clis/gh.js";
import * as git from "../lib/clis/git.js";
import {
	errorMessage,
	killInFlightCommands,
	waitForInFlightCommands,
} from "../lib/clis/process.js";
import { changedFiles, push, repoSlug, resolveGitDir } from "../lib/git.js";
import { postStatus, statuses } from "../lib/github.js";
import { lockAndReExec } from "../lib/lock.js";
import { postPrComment } from "../lib/pr-comment.js";
import {
	killRunningChecks,
	type PostedResult,
	type Result,
	runCheck,
	terminateRunningChecks,
} from "./checks.js";
import {
	outcome,
	postingOutcome,
	resultPost,
	shutdownPosts,
} from "./outcome.js";
import { planRun } from "./plan.js";
import { printCheckResults, printFailurePreviews } from "./report.js";
import { type Event, resolveJobs, start, step } from "./schedule.js";

async function preflight(options: Options) {
	const dirty = await git.workingTreeStatus();
	if (dirty) {
		const files = dirty
			.split("\n")
			.map((line) => line.slice(3))
			.join(", ");
		throw new Error(
			`error: ${dirty.split("\n").length} uncommitted changes (${files}); run git commit or git stash, then lapdog checks`,
		);
	}
	const branch = await git.currentBranch();
	let defaultBranch = "main";
	try {
		defaultBranch = (await git.remoteDefaultBranch()).replace("origin/", "");
	} catch {
		/* no remote HEAD */
	}
	if (branch === defaultBranch)
		throw new Error(
			`error: on default branch ${defaultBranch}; run git switch -c <branch>, then lapdog checks`,
		);
	try {
		await checkAuth();
	} catch {
		throw new Error(
			"error: no GitHub token; run gh auth login, then lapdog checks",
		);
	}
	const config = await loadChecks();
	const sha = await git.headCommit();
	if (options.noPush) {
		try {
			await checkCommit(await repoSlug(), sha);
		} catch {
			throw new Error(
				`error: ${sha.slice(0, 7)} is not on GitHub; run lapdog checks without --no-push`,
			);
		}
	}
	return { ...config, branch, defaultBranch, sha };
}

// Handlers are installed before preflight: that early handler just exits
// 130 (nothing has run and nothing has been posted), killing any in-flight
// git/gh child and waiting, bounded, for it to be gone so nothing
// observable outlives the Run. The stateful handler below replaces it
// after the push.
const EARLY_EXIT_WAIT_MS = 3000;

function installEarlySignalHandlers(): () => void {
	let signaled = false;
	const onSignal = () => {
		// A second signal skips the wait and force-exits at once.
		if (signaled) process.exit(130);
		signaled = true;
		void (async () => {
			try {
				const killed = killInFlightCommands();
				await waitForInFlightCommands(killed, EARLY_EXIT_WAIT_MS);
			} finally {
				process.exit(130);
			}
		})();
	};
	process.on("SIGINT", onSignal);
	process.on("SIGTERM", onSignal);
	process.on("SIGHUP", onSignal);
	return () => {
		process.off("SIGINT", onSignal);
		process.off("SIGTERM", onSignal);
		process.off("SIGHUP", onSignal);
	};
}

// Test seam: records the handler-swap order, so a test can prove the
// stateful handler is installed before the early one is removed and no
// stretch runs on Node's default signal behavior.
function recordSwap(step: string): void {
	const log = process.env.LAPDOG_SWAP_LOG;
	if (!log) return;
	try {
		appendFileSync(log, `${step}\n`);
	} catch {
		/* test-only log */
	}
}

// All shutdown posts share one global budget, so a Run with many Checks
// cannot spend one per-post timeout per blocked post before exiting 130.
const SHUTDOWN_BUDGET_MS = 10_000;

type RunState = {
	phase: "running" | "posting" | "done";
	stop: AbortController;
	toRun: Check[];
	results: Map<string, PostedResult>;
	pendingPosted: Set<string>;
	pendingDone: Set<Promise<void>>;
	finalPosts: Map<string, Promise<boolean>>;
	stopScheduling?: () => void;
	sha: string;
};

function postFinal(
	state: RunState,
	post: StatusPost,
	timeout?: number,
): Promise<boolean> {
	const existing = state.finalPosts.get(post.context);
	if (existing) return existing;
	const posted = postStatus(post, state.sha, timeout);
	state.finalPosts.set(post.context, posted);
	return posted;
}

async function postShutdownStatuses(
	state: RunState,
	completed: Map<string, PostedResult>,
	deadline: number,
): Promise<void> {
	// A pending post must settle before a replacement for its context starts.
	await Promise.all(state.pendingDone);
	for (const post of shutdownPosts(
		state.toRun,
		completed,
		state.pendingPosted,
	)) {
		if (state.finalPosts.has(post.context)) continue;
		const remaining = deadline - Date.now();
		if (remaining <= 0) break;
		await postFinal(state, post, remaining);
	}
	await Promise.all(state.finalPosts.values());
}

function installSignalHandlers(state: RunState) {
	const exit = () => {
		killInFlightCommands();
		killRunningChecks();
		process.exit(130);
	};
	const onSignal = () => {
		if (state.stop.signal.aborted || state.phase === "done") exit();
		state.stop.abort();
		const deadline = Date.now() + SHUTDOWN_BUDGET_MS;
		setTimeout(exit, SHUTDOWN_BUDGET_MS).unref();
		if (state.phase === "posting") return; // runChecks() exits 130 after posting
		state.stopScheduling?.();
		const completed = new Map(state.results);
		void (async () => {
			try {
				await terminateRunningChecks();
				await postShutdownStatuses(state, completed, deadline);
			} finally {
				exit();
			}
		})();
	};
	process.on("SIGINT", onSignal);
	process.on("SIGTERM", onSignal);
	process.on("SIGHUP", onSignal);
}

function runScheduled(
	run: Check[],
	state: RunState,
	jobs: number,
	root: string,
	ports: Ports,
): Promise<{ results: Result[]; announceFailures: number }> {
	return new Promise((resolve, reject) => {
		let transition = start(run, jobs);
		let announceFailures = 0;
		const blocked: Result[] = [];
		const dispatch = (event: Event) => {
			if (transition.done) return;
			transition = step(transition.state, event);
			execute();
		};
		const execute = () => {
			for (const command of transition.commands) {
				const { check } = command;
				switch (command.type) {
					case "announce": {
						const post = postStatus(pendingStatus(check.name), state.sha).then(
							(posted) => {
								if (posted) state.pendingPosted.add(statusContext(check.name));
								else announceFailures += 1;
							},
						);
						state.pendingDone.add(post);
						void post
							.then(() => {
								state.pendingDone.delete(post);
								dispatch({ type: "announced", name: check.name });
							})
							.catch(reject);
						break;
					}
					case "start":
						void runCheck(check, root, ports, state.sha, state.stop.signal)
							.then((result) => {
								if (state.stop.signal.aborted) return;
								state.results.set(check.name, result);
								void postFinal(state, resultPost(result));
								dispatch({
									type: "finished",
									name: check.name,
									passed: result.status === "passed",
								});
							})
							.catch(reject);
						break;
					case "block":
						blocked.push({
							check,
							status: "blocked",
							duration: 0,
							blockedOn: command.on,
						});
						break;
				}
			}
			if (transition.done) {
				delete state.stopScheduling;
				resolve({
					results: [...state.results.values(), ...blocked],
					announceFailures,
				});
			}
		};
		state.stopScheduling = () => dispatch({ type: "interrupted" });
		execute();
	});
}

type Options = {
	force: boolean;
	noPush: boolean;
	noUpload?: boolean;
	jobs?: number;
	lock?: string;
	noLock: boolean;
	only?: string[];
};
// --only names cannot be validated at parse time: the valid names come from
// lapdog.yml, which preflight loads. Same exit-2 shape as parse errors, so
// nothing is pushed, run, or posted when a name is unknown.
function validateOnly(options: Options, checks: Check[]): void {
	if (!options.only) return;
	const names = checks.map((check) => check.name);
	for (const name of options.only) {
		if (names.includes(name)) continue;
		console.error(
			`error: unknown Check "${name}" for --only; Checks: ${names.join(", ")}`,
		);
		process.exitCode = 2;
		throw new Error("ARGUMENT_ERROR");
	}
}

export async function runChecks(options: Options, ports: Ports) {
	let state: RunState | undefined;
	try {
		// One Run at a time: the lock wraps the whole Run, from the Clean
		// Tree check to the last status post. When this call takes the lock,
		// it re-execs the CLI under flock and never returns here.
		await lockAndReExec(options);
		const stopEarlySignals = installEarlySignalHandlers();
		const info = await preflight(options);
		validateOnly(options, info.checks);
		await push(info.branch, options.noPush, info.sha);
		// The stateful handler is installed before the early one is removed,
		// so no stretch — now or after future edits — runs on Node's default
		// signal behavior.
		state = {
			phase: "running",
			stop: new AbortController(),
			toRun: [],
			results: new Map(),
			pendingPosted: new Set(),
			pendingDone: new Set(),
			finalPosts: new Map(),
			sha: info.sha,
		};
		installSignalHandlers(state);
		recordSwap("stateful-installed");
		recordSwap("early-removed");
		stopEarlySignals();
		const latestStatuses = await statuses(info.sha);
		const changed = await changedFiles(info.defaultBranch);
		const plan = planRun(info.checks, {
			only: options.only,
			force: options.force,
			passed: new Set(
				[...latestStatuses].flatMap(([context, status]) =>
					status.state === "success" ? [context] : [],
				),
			),
			changed,
		});
		state.toRun = plan.run;
		for (const check of plan.run) {
			const status = latestStatuses.get(statusContext(check.name));
			if (status?.state === "pending" || status?.state === "error")
				console.error(
					`${check.name}  latest status on GitHub is ${status.state} (${status.description}); running it again`,
				);
		}
		const gitDir = await resolveGitDir();
		const logDir = join(gitDir, "lapdog", "logs", info.sha.slice(0, 7));
		await mkdir(logDir, { recursive: true });
		if (state.stop.signal.aborted) return;
		const { results: ran, announceFailures } = await runScheduled(
			plan.run,
			state,
			resolveJobs(options.jobs, info.jobs),
			process.cwd(),
			ports,
		);
		if (state.stop.signal.aborted) return; // the signal handler posts and exits 130
		state.phase = "posting";
		const result = outcome(plan, ran, info.sha);
		for (const log of result.logs) {
			await writeFile(join(logDir, `${log.check.name}.log`), log.log ?? "");
			const post = result.posts.find(
				(p) => p.context === statusContext(log.check.name),
			);
			if (post)
				await writeFile(
					join(logDir, `${log.check.name}.json`),
					JSON.stringify({ sha: info.sha, post }),
				);
		}
		let exitCode = result.exitCode;
		if (result.message === undefined) {
			printCheckResults(result.results, result.width);
			printFailurePreviews(result.logs, info.sha);
			const run = state;
			const posts = await Promise.all(
				result.posts.map((post) => postFinal(run, post)),
			);
			const posted = posts.filter(Boolean).length;
			state.phase = "done";
			const repo = await repoSlug();
			const summary = postingOutcome(result, repo, info.sha, {
				posted,
				pendingFailures: announceFailures,
				finalFailures: posts.length - posted,
			});
			if (summary.message !== undefined) console.log(summary.message);
			exitCode = summary.exitCode;
			if (!state.stop.signal.aborted) {
				try {
					const uploaded = await uploadRun({
						repo,
						sha: info.sha,
						branch: info.branch,
						posts: result.posts,
						logs: result.logs,
						noUpload: options.noUpload,
					});
					if (uploaded) {
						await Promise.all(
							result.posts.map((post) =>
								postStatus({ ...post, targetUrl: uploaded.url }, info.sha),
							),
						);
					}
				} catch {
					/* upload failures never change the exit code */
				}
				try {
					const comment = await postPrComment(repo, info.branch, info.sha);
					if (comment) {
						console.log(`updated the lapdog comment on ${repo}#${comment.pr}`);
					} else {
						console.log(
							`no open pull request on ${repo} for ${info.branch}; not posting a comment`,
						);
					}
				} catch (commentError) {
					console.error(
						`warning: could not update PR comment (${errorMessage(commentError)})`,
					);
				}
			}
		} else {
			state.phase = "done";
			console.log(result.message);
		}
		if (state.stop.signal.aborted) process.exit(130);
		process.exitCode = exitCode;
	} catch (error) {
		if (errorMessage(error) !== "ARGUMENT_ERROR") {
			console.error(errorMessage(error));
			process.exitCode = 1;
		}
	} finally {
		if (state?.stop.signal.aborted && state.phase === "posting") {
			await Promise.all(state.finalPosts.values());
			process.exit(130);
		}
		if (state && !state.stop.signal.aborted && state.phase !== "done") {
			state.stopScheduling?.();
			state.stop.abort();
			const completed = new Map(state.results);
			await terminateRunningChecks();
			await postShutdownStatuses(
				state,
				completed,
				Date.now() + SHUTDOWN_BUDGET_MS,
			);
		}
	}
}
