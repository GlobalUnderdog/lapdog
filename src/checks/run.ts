import { appendFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import process from "node:process";
import { checkCompleted, describeCheck } from "../core/outcomes.js";
import type { Ports } from "../core/ports.js";
import {
	checkStatus,
	pendingStatus,
	type StatusPost,
	statusContext,
} from "../core/status.js";
import { type Check, loadChecks } from "../lib/check-config.js";
import { createCLIStore } from "../lib/cli-store.js";
import {
	buildActArgs,
	checkAct,
	checkDocker,
	ensureDockerImages,
	killRunningAct,
	prepareNeutralCopy,
	removeNeutralCopy,
	runActProcess,
	terminateRunningAct,
} from "../lib/clis/act.js";
import { checkAuth, checkCommit } from "../lib/clis/gh.js";
import * as git from "../lib/clis/git.js";
import {
	errorMessage,
	killInFlightCommands,
	waitForInFlightCommands,
} from "../lib/clis/process.js";
import { changedFiles, dirtyTreeMessage, push, repoSlug } from "../lib/git.js";
import { postStatus } from "../lib/github.js";
import { lockAndReExec } from "../lib/lock.js";
import { postPrComment } from "../lib/pr-comment.js";
import { ActEventTracker } from "./act-events.js";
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
import {
	type ScannedWorkflow,
	scanWorkflow,
	trimWorkflow,
} from "./workflow-scan.js";

type WorkflowSource = {
	relPath: string;
	yamlText: string;
	scanned: ScannedWorkflow;
};

async function loadWorkflowSource(
	workflowPath: string,
): Promise<WorkflowSource> {
	const root = process.cwd();
	const absPath = resolve(root, workflowPath);
	const relPath = relative(root, absPath);
	if (relPath.startsWith("..") || relPath === "") {
		throw new Error(
			`error: workflow file must be inside the repository: ${workflowPath}`,
		);
	}
	let yamlText: string;
	try {
		yamlText = await readFile(absPath, "utf8");
	} catch {
		throw new Error(`error: workflow file not found: ${workflowPath}`);
	}
	const scanned = scanWorkflow(relPath, yamlText);
	await checkDocker();
	await checkAct();
	await ensureDockerImages(scanned.images, (image) => {
		console.error(`pulling ${image} (first run only)`);
	});
	return { relPath, yamlText, scanned };
}

async function preflight(options: Options) {
	const dirty = await git.workingTreeStatus();
	if (dirty) throw new Error(`error: ${dirtyTreeMessage(dirty, "checks")}`);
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
	let checks: Check[];
	let jobs: number | undefined;
	let workflow: WorkflowSource | undefined;
	if (options.fromWorkflow === undefined) {
		const config = await loadChecks();
		checks = config.checks;
		jobs = config.jobs;
	} else {
		workflow = await loadWorkflowSource(options.fromWorkflow);
		checks = workflow.scanned.checks;
	}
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
	return { checks, jobs, workflow, branch, defaultBranch, sha };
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
		killRunningAct();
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
				await Promise.all([terminateRunningChecks(), terminateRunningAct()]);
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

async function runWorkflowWithAct(
	workflow: WorkflowSource,
	run: Check[],
	state: RunState,
	jobs: number | undefined,
	root: string,
	ports: Ports,
): Promise<{ results: Result[]; announceFailures: number }> {
	if (run.length === 0) return { results: [], announceFailures: 0 };

	const keepJobIds = new Set(
		run.map((check) => workflow.scanned.jobIds.get(check.name) ?? check.name),
	);
	const trimmedWorkflowYaml = trimWorkflow(workflow.yamlText, keepJobIds);
	const slug = await repoSlug();
	const repoName = slug.split("/")[1] ?? "repo";
	const copyDir = await prepareNeutralCopy({
		root,
		sha: state.sha,
		repoName,
		workflowRelPath: workflow.relPath,
		trimmedWorkflowYaml,
	});

	const tracker = new ActEventTracker(
		run,
		workflow.scanned.jobIds,
		workflow.scanned.matrixLegs,
	);
	const pendingByCheck = new Map<string, Promise<void>>();
	let announceFailures = 0;

	const timeoutMs = Math.max(
		1_000,
		run.reduce((sum, check) => sum + check.timeout * 1000, 0),
	);
	const args = buildActArgs({
		event: workflow.scanned.event,
		workflowPath: workflow.relPath,
		jobs,
		platforms: workflow.scanned.platforms,
	});

	try {
		const actResult = await runActProcess({
			args,
			cwd: copyDir,
			timeoutMs,
			signal: state.stop.signal,
			onLine: (line) => {
				if (state.stop.signal.aborted) return;
				const events = tracker.ingestLine(line, ports.now().getTime());
				for (const event of events) {
					if (event.type === "pending") {
						console.error(`running ${event.check.name}…`);
						const post = postStatus(
							pendingStatus(event.check.name),
							state.sha,
						).then((posted) => {
							if (posted) {
								state.pendingPosted.add(statusContext(event.check.name));
							} else {
								announceFailures += 1;
							}
						});
						state.pendingDone.add(post);
						pendingByCheck.set(event.check.name, post);
						void post.finally(() => {
							state.pendingDone.delete(post);
						});
					} else if (event.type === "finished") {
						state.results.set(event.result.check.name, event.result);
						const pending = pendingByCheck.get(event.result.check.name);
						const post = resultPost(event.result);
						if (pending) {
							void pending.then(() => {
								if (!state.stop.signal.aborted) void postFinal(state, post);
							});
						} else {
							void postFinal(state, post);
						}
					}
				}
			},
		});

		if (state.stop.signal.aborted) {
			return { results: [...state.results.values()], announceFailures };
		}
		await Promise.all(state.pendingDone);
		const results = tracker.finalize(ports.now().getTime(), {
			timedOut: actResult.timedOut,
		});
		for (const res of results) {
			state.results.set(res.check.name, res);
		}
		return { results, announceFailures };
	} finally {
		await removeNeutralCopy(copyDir);
	}
}

type Options = {
	fromWorkflow?: string;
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
		const store = await createCLIStore();
		const latestStatuses = await store
			.listChecks(info.sha)
			.then(({ checks }) => new Map(checks.map((check) => [check.name, check])))
			.catch((error) => {
				console.error(
					`warning: could not read earlier results (${errorMessage(error)}); running every selected Check`,
				);
				return new Map();
			});
		const changed = await changedFiles(info.defaultBranch);
		const plan = planRun(info.checks, {
			only: options.only,
			force: options.force,
			latest: latestStatuses,
			changed,
		});
		state.toRun = plan.run;
		for (const check of plan.run) {
			const status = latestStatuses.get(check.name)?.outcome;
			if (status && !checkCompleted(status))
				console.error(
					`${check.name}  latest result is ${status.status} (${describeCheck(status)}); running it again`,
				);
		}

		if (state.stop.signal.aborted) return;
		const { results: ran, announceFailures } = info.workflow
			? await runWorkflowWithAct(
					info.workflow,
					plan.run,
					state,
					options.jobs,
					process.cwd(),
					ports,
				)
			: await runScheduled(
					plan.run,
					state,
					resolveJobs(options.jobs, info.jobs),
					process.cwd(),
					ports,
				);
		if (state.stop.signal.aborted) return; // the signal handler posts and exits 130
		state.phase = "posting";
		const result = outcome(
			plan,
			ran,
			info.sha,
			info.workflow?.scanned.notRun ?? [],
		);
		const checkWritePayload = {
			sha: info.sha,
			branch: info.branch,
			checks: result.checks,
			logs: result.logs.map((entry) => ({
				name: entry.check.name,
				log: entry.log,
			})),
			notRun: info.workflow
				? {
						workflowFile: info.workflow.scanned.workflowFile,
						entries: result.notRun.map(({ job, reason }) => ({ job, reason })),
					}
				: undefined,
		};
		let exitCode = result.exitCode;
		printCheckResults(result.results, result.width, ports.now(), result.notRun);
		if (result.message === undefined) {
			const run = state;
			const posts = await Promise.all(
				result.checks
					.map(({ name, outcome }) => checkStatus(name, outcome))
					.map((post) => postFinal(run, post)),
			);
			const posted = posts.filter(Boolean).length;
			state.phase = "done";
			const repo = await repoSlug();
			const summary = postingOutcome(result, repo, info.sha, {
				posted,
				pendingFailures: announceFailures,
				finalFailures: posts.length - posted,
			});
			exitCode = summary.exitCode;
			const printSummary = () => {
				if (summary.message !== undefined) console.log(summary.message);
			};
			if (state.stop.signal.aborted) {
				await printFailurePreviews(result.results, store, info.sha);
				printSummary();
			} else {
				// Previews come before the totals line, and still print if the write fails.
				const written = await store
					.writeChecks({
						...checkWritePayload,
						repo,
						noUpload: options.noUpload,
					})
					.catch(async (writeError) => {
						await printFailurePreviews(result.results, store, info.sha);
						printSummary();
						throw writeError;
					});
				await printFailurePreviews(
					result.results,
					store,
					info.sha,
					written.localPaths,
				);
				printSummary();
				if (written.uploadError)
					console.error(
						`warning: results not uploaded (${written.uploadError}); a signed-in rerun will not reuse them`,
					);
				if (written.url) {
					await Promise.all(
						result.checks
							.map(({ name, outcome }) => checkStatus(name, outcome))
							.map((post) =>
								postStatus({ ...post, targetUrl: written.url }, info.sha),
							),
					);
				}
				try {
					const comment = await postPrComment(repo, info.branch, info.sha, {
						store,
					});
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
			await store.writeChecks({
				...checkWritePayload,
				noUpload: true,
			});
			state.phase = "done";
			await printFailurePreviews(result.results, store, info.sha);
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
			await Promise.all([terminateRunningChecks(), terminateRunningAct()]);
			await postShutdownStatuses(
				state,
				completed,
				Date.now() + SHUTDOWN_BUDGET_MS,
			);
		}
	}
}
