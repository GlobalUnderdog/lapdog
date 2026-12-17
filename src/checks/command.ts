import { type Command, Option } from "commander";
import { realPorts } from "../lib/ports.js";
import { runChecks } from "./run.js";

const HELP = `Usage: lapdog checks [options]\n\nPush the current branch, run every Check in lapdog.yml (or a GitHub Actions\nworkflow with --from-workflow), and post one Commit Status (lapdog/<check>)\nper Check to the pushed commit on GitHub.\nEach Check posts pending ("running…") while it runs, then its final state.\nA Check with depends_on starts once its dependencies have passed; one whose\ndependency failed is blocked and reports what it depends on. A Check with
run_if_changed runs only when changed files match its GitHub Actions-style globs;
use ! patterns for exclusions. Prints one line\nper Check in config order; logs go to .git/lapdog/attachments/checks/<id>/.\n\nOptions:\n  --from-workflow <path>  run jobs from a GitHub Actions workflow file\n                          through act instead of lapdog.yml\n  --force                 run every Check, even ones with results on this\n                          commit (default: reuse them; path filters still apply)\n  --only <names>          run only the named Checks plus what they depend on,\n                          comma-separated; the rest keep their Commit Statuses\n                          from earlier Runs\n  --no-push               don't push; HEAD must already be on GitHub (default: push)\n  --no-upload             don't upload the Run and logs when logged in\n  -j, --jobs <N>          run up to N Checks at once (default: the jobs value in\n                          lapdog.yml, or all Checks at once)\n  --lock <path>           take this lock file so only one Run happens at a time;\n                          a Run waits its turn (default: $LAPDOG_LOCK, or\n                          ~/.cache/lapdog.lock)\n  --no-lock               don't wait for a lock; run alongside other Runs\n  -V, --version           print the version\n  -h, --help              print this help\n\nExamples:\n  lapdog checks                                          run after each commit\n  lapdog checks --from-workflow .github/workflows/ci.yml run a GitHub Actions workflow via act\n  lapdog checks --force                                  re-run everything, e.g. to rule out a flaky pass\n  lapdog checks --only unit                              run one Check, e.g. after fixing a failure\n  lapdog checks --no-push                                the commit was already pushed some other way\n  lapdog checks --jobs 1                                 run Checks one at a time, e.g. if they conflict\n  lapdog checks --no-lock                                don't wait for another Run to finish\n\nExit codes:\n  0    every Check passed, was path-skipped, or was not run\n  1    a Check failed or was blocked, or the Run could not start\n  2    unknown option or argument\n  130  interrupted (Ctrl-C, SIGTERM, or SIGHUP): running Checks are killed and the\n       unfinished ones post error/interrupted\n`;
export function configureChecks(command: Command, version: string): void {
	command
		.description(
			"Run lapdog.yml or workflow checks and post GitHub Commit Statuses",
		)
		.configureHelp({ formatHelp: () => HELP })
		.version(version)
		.option(
			"--from-workflow <path>",
			"run Checks from a GitHub Actions workflow file via act",
		)
		.option("--force", "run Checks with existing results", false)
		.addOption(new Option("--only [names]", "run the named Checks").preset(""))
		.option("--no-push", "skip pushing the current branch")
		.option("--no-upload", "skip uploading the Run and logs when logged in")
		.option("-j, --jobs <N>", "maximum number of parallel Checks", (value) => {
			if (!/^\d+$/.test(value) || Number(value) < 1) {
				command.error(
					`error: invalid value "${value}" for --jobs; use a positive integer, such as --jobs 4`,
					{ exitCode: 2 },
				);
			}
			return Number(value);
		})
		.option("--lock <path>", "set the lock file path")
		.addOption(
			// Keep --lock and --no-lock distinct so supplying both is an error.
			Object.assign(new Option("--no-lock", "run without waiting for a lock"), {
				attributeName: () => "noLock",
			}),
		)
		.action(
			async ({
				fromWorkflow,
				force,
				only,
				push,
				upload,
				jobs,
				lock,
				noLock,
			}: {
				fromWorkflow?: string;
				force: boolean;
				only?: string;
				push: boolean;
				upload: boolean;
				jobs?: number;
				lock?: string;
				noLock?: false;
			}) => {
				if (fromWorkflow === "") {
					command.error(
						"error: --from-workflow needs a workflow file path, e.g. --from-workflow .github/workflows/ci.yml",
						{ exitCode: 2 },
					);
				}
				if (lock === "") {
					command.error(
						"error: --lock needs a file path, e.g. --lock /tmp/lapdog.lock",
						{ exitCode: 2 },
					);
				}
				if (noLock === false && lock !== undefined) {
					command.error("error: use --no-lock or --lock, not both", {
						exitCode: 2,
					});
				}
				await runChecks(
					{
						fromWorkflow,
						force,
						noPush: !push,
						noUpload: !upload,
						jobs,
						lock,
						noLock: noLock === false,
						only: only?.split(",").map((name) => name.trim()),
					},
					realPorts(),
				);
			},
		);
}
