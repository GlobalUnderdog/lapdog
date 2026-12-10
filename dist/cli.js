import { readFileSync } from "node:fs";
import process from "node:process";
function loadVersion() {
    try {
        const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
        if (typeof packageJson.version !== "string" || packageJson.version === "")
            throw new Error("missing version");
        return packageJson.version;
    }
    catch {
        throw new Error("error: package.json: unable to read version");
    }
}
const VERSION = loadVersion();
export const ROOT_HELP = `Usage: lapdog <command> [options]

Commands:
  checks     Run lapdog.yml checks and post GitHub Commit Statuses
  screens    Compare Storybook screenshots across Git revisions

Options:
  -h, --help       print this help
  -V, --version    print the version

Run lapdog <command> --help for command options.
Omitting the command runs checks.
`;
const HELP = `Usage: lapdog checks [options]\n\nPush the current branch, run every Check in lapdog.yml, and post one\nCommit Status (lapdog/<check>) per Check to the pushed commit on GitHub.\nEach Check posts pending ("running…") while it runs, then its final state.\nA Check with depends_on starts once its dependencies have passed; one whose\ndependency failed is blocked and reports what it depends on. A Check with
run_if_changed runs only when changed files match its GitHub Actions-style globs;
use ! patterns for exclusions. Prints one line\nper Check in lapdog.yml list order; logs go to .git/lapdog/logs/<sha>/.\n\nOptions:\n  --force          run every Check, even ones that already passed on this\n                   commit (default: skip them; path filters still apply)\n  --only <names>   run only the named Checks plus what they depend on,\n                   comma-separated; the rest keep their Commit Statuses\n                   from earlier Runs\n  --no-push        don't push; HEAD must already be on GitHub (default: push)\n  -j, --jobs <N>   run up to N Checks at once (default: the jobs value in\n                   lapdog.yml, or all Checks at once)\n  --lock <path>    take this lock file so only one Run happens at a time;\n                   a Run waits its turn (default: $LAPDOG_LOCK, or\n                   ~/.cache/lapdog.lock)\n  --no-lock        don't wait for a lock; run alongside other Runs\n  -V, --version    print the version\n  -h, --help       print this help\n\nExamples:\n  lapdog checks              run after each commit\n  lapdog checks --force      re-run everything, e.g. to rule out a flaky pass\n  lapdog checks --only unit  run one Check, e.g. after fixing a failure\n  lapdog checks --no-push    the commit was already pushed some other way\n  lapdog checks --jobs 1     run Checks one at a time, e.g. if they conflict\n  lapdog checks --no-lock    don't wait for another Run to finish\n\nExit codes:\n  0    every Check passed or had already passed\n  1    a Check failed or was blocked, or the Run could not start\n  2    unknown option or argument\n  130  interrupted (Ctrl-C, SIGTERM, or SIGHUP): running Checks are killed and the\n       unfinished ones post error/interrupted\n`;
export function parseArgs(argv) {
    const options = { force: false, noPush: false, noLock: false };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === "--force")
            options.force = true;
        else if (arg === "--only") {
            const value = argv[++i];
            options.only = (value ?? "").split(",").map((name) => name.trim());
        }
        else if (arg === "--no-push")
            options.noPush = true;
        else if (arg === "--lock") {
            const value = argv[++i];
            if (!value) {
                console.error("error: --lock needs a file path, e.g. --lock /tmp/lapdog.lock");
                process.exitCode = 2;
                throw new Error("ARGUMENT_ERROR");
            }
            options.lock = value;
        }
        else if (arg === "--no-lock")
            options.noLock = true;
        else if (arg === "-j" || arg === "--jobs") {
            const value = argv[++i];
            if (!(value && /^\d+$/.test(value)) || Number(value) < 1) {
                console.error(`error: invalid value "${value ?? ""}" for --jobs; use a positive integer, such as --jobs 4`);
                process.exitCode = 2;
                throw new Error("ARGUMENT_ERROR");
            }
            options.jobs = Number(value);
        }
        else if (arg === "-V" || arg === "--version") {
            process.stdout.write(`${VERSION}\n`);
            process.exit(0);
        }
        else if (arg === "-h" || arg === "--help") {
            process.stdout.write(HELP);
            process.exit(0);
        }
        else if (arg.startsWith("-")) {
            console.error(`error: unknown option ${arg}; valid options: --force, --only, --no-push, --jobs, --lock, --no-lock, --help, --version`);
            process.exitCode = 2;
            throw new Error("ARGUMENT_ERROR");
        }
        else {
            console.error(`error: unexpected argument "${arg}"; lapdog checks takes no positional arguments`);
            process.exitCode = 2;
            throw new Error("ARGUMENT_ERROR");
        }
    }
    if (options.noLock && options.lock !== undefined) {
        console.error("error: use --no-lock or --lock, not both");
        process.exitCode = 2;
        throw new Error("ARGUMENT_ERROR");
    }
    return options;
}
// --only names cannot be validated at parse time: the valid names come from
// lapdog.yml, which preflight loads. Same exit-2 shape as parse errors, so
// nothing is pushed, run, or posted when a name is unknown.
export function validateOnly(options, checks) {
    if (!options.only)
        return;
    const names = checks.map((check) => check.name);
    for (const name of options.only) {
        if (names.includes(name))
            continue;
        console.error(`error: unknown Check "${name}" for --only; Checks: ${names.join(", ")}`);
        process.exitCode = 2;
        throw new Error("ARGUMENT_ERROR");
    }
}
