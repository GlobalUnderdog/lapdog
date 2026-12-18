# `lapdog` Usage

The Author commits and runs `lapdog checks`. The Runner checks for a Clean Tree, pushes the current branch, runs every Check in `lapdog.yml`, and posts one Commit Status per Check to GitHub. While Checks run, each one shows as `pending` (`running…`) on GitHub; the result replaces it when the Check finishes. It exits 0 only if every Check passed.

```console
$ git commit -m "Add login form"
$ lapdog checks
```

---

## Install

```console
$ pnpm add -D github:GlobalUnderdog/lapdog#v2.0.0
$ pnpm add -D github:GlobalUnderdog/lapdog#release
```

Install a newer tag to upgrade. `main` carries source only, so installs come from the `release` branch tags.

The Runner needs `git` and `gh` on PATH. Checks run in the Author's normal shell.

---

## `lapdog init`

```console
$ lapdog init --install-skill
created lapdog.yml
4 Checks: lint, typecheck, test, build
installed .claude/skills/lapdog/SKILL.md
installed .agents/skills/lapdog/SKILL.md

Next:
1. Review lapdog.yml: one Check for each command your pull request workflows run.
2. Commit it on a feature branch.
3. Run `pnpm exec lapdog checks` and fix what fails until it exits 0.
```

- It writes `lapdog.yml` at the repository root and never overwrites one.
- A `package.json` script becomes a Check if it is named `lint`, `format:check`, `typecheck`, `type-check`, `check`, `test`, `test:unit`, `test:integration`, `build`, `test:e2e`, `e2e`, or `verify`. A Check name uses `-` for `:`.
- The package manager comes from `packageManager`, else the lockfile, else npm.
- A script that runs another Check depends on it. A script that only runs other Checks is left out.
- Workflow `run:` commands that no Check covers are listed as comments in `lapdog.yml`.
- With no matching script, it writes no file and prints the workflow commands.
- `--install-skill` writes the skill for Claude Code and Codex, replacing an older copy.

## Local Store

All worktrees share `$(git rev-parse --git-common-dir)/lapdog/`. In a regular checkout this is `.git/lapdog/`. Lapdog opens `lapdog.db` in SQLite WAL mode and applies pending migrations. A lapdog older than the database stops with an error, so upgrade it in that worktree. Use read-only queries for inspection. External writes are unsupported. During development the schema may change without a data migration.

**Upgrade note.** Lapdog ignores the earlier JSON layouts. Delete the old `runs/`, `logs/` and `screens/` directories under each Git directory's `lapdog/` once you've saved anything you need.

Each run has an `id`, a nullable `branch` (null for detached HEAD) and a `created_at` timestamp. Timestamps are Unix milliseconds. Status `state` is `success`, `failure`, `error` or `pending`. Commits use full SHAs.

| Table          | Local columns and meaning                                                                                                                                                                                                                                                                    |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check_run`    | `sha` identifies the commit. Optional `not_run` JSON contains `workflowFile` and `entries` with `job` and `reason`. The latest entries per workflow replace earlier ones, including an empty list.                                                                                           |
| `check_result` | `run_id` references the Check run. Each `name` has a `state`, a status `description` and an optional `log_artifact_id`. Reruns retain earlier results.                                                                                                                                       |
| `command_run`  | The 10-hex-digit `id` identifies a command on `sha`. Replay uses `name`, JSON argument array `argv` and repository-relative `cwd`. Results include `state`, `description`, `outcome` (passed, failed or timed-out), `exit_code`, `duration_ms`, `started_at` and optional `log_artifact_id`. |
| `screen_run`   | `base_sha` and `head_sha` identify the comparison. `note` and `storybook_config` describe the report.                                                                                                                                                                                        |
| `screen_story` | `screen_run_id`, `story_id`, `title`, `name`, `status` (changed, added or removed) and optional `before_artifact_id`, `after_artifact_id` and `diff_artifact_id` identify each story and its images.                                                                                         |
| `artifact`     | Each file has an `id`, `pathname`, `content_type`, `size_bytes` and `created_at`. Screenshots can also have a durable GitHub attachment link in `github_url`.                                                                                                                                |

Paths in `artifact.pathname` are relative to `attachments/` beside the database. Check logs live in `checks/<id>/<name>.log`, including workflow subdirectories. Command output and extra files live in `run/<id>/`, with the log named `output.log`. Story PNGs live in `screens/<id>/`.

To list every Check result on HEAD, newest first, run

```sh
sqlite3 -readonly "$(git rev-parse --git-common-dir)/lapdog/lapdog.db" "
  select r.name, r.state, r.description, a.pathname
  from check_result r join check_run c on c.id = r.run_id
  left join artifact a on a.id = r.log_artifact_id
  where c.sha = '$(git rev-parse HEAD)'
  order by c.created_at desc, c.id desc"
```

## `lapdog run`

Record a one-off command, look up its result by commit and name, or repeat it with `--force`.

```console
$ lapdog run --name migrate -- pnpm db:migrate --dry-run
migrate  passed  12s
recorded 4ab31c2 for 3f9c2ab
$ lapdog run --name migrate
migrate  passed  12s  reused 4ab31c2, 2h ago at 3f9c2ab
$ lapdog run --commit 3f9c2ab --name migrate --force
running migrate at 3f9c2ab in /tmp/lapdog-run-x1Yz
migrate  passed  11s
recorded 9c1e2f0 for 3f9c2ab
matches 4ab31c2: passed
```

`lapdog run [--commit <ref>] [--name <name>] [--force] [--status] [--no-upload] [--timeout <s>] [-- <argv...>]`

Running at HEAD requires a clean tree. A different commit runs in a temporary detached worktree with only committed files, so you may need to install dependencies. Without arguments, supply `--name` to look up the latest Record or replay its command with `--force`. With arguments, the name defaults to the command name and its arguments up to the first flag. Changing the arguments or repository-relative working directory runs a new command. `--force` compares the new outcome with the previous Record when one exists. Set environment variables and timeouts again when replaying.

Records live in `.git/lapdog/lapdog.db` and include the command, commit, outcome, duration, and output log. Write extra files to `$LAPDOG_ATTACH_DIR` to collect them as Attachments. `--status` posts `lapdog/run/<name>` to GitHub. For a reused Record, it posts the final result once each time you request `--status`. When signed in (`lapdog auth login`), a fresh run also uploads its Record and output log (up to 10 MB) unless `--no-upload` is passed; a reused result is not uploaded. Upload failures warn on stderr and never change the exit code.

The exit code follows the command. A timeout exits 124, and lapdog errors exit 2. Ctrl-C during execution exits 130, writes no Record, and changes a pending status to `error`.

## Configure Checks

`lapdog.yml` at the repository root lists Checks under `checks`; each Check has a `name` and a shell `command`, and the name becomes the Commit Status `lapdog/<name>`. List order matters: it is the output order, and among Checks that are ready at the same time, the start order.

```yaml
timeout: 60 # seconds one Check may run; optional; default 60
jobs: 3 # Checks at once; optional; default all at once
checks:
  - name: lint
    command: pnpm lint
  - name: typecheck
    command: pnpm typecheck
    depends_on: [lint] # optional; this Check waits for lint to pass
  - name: unit
    command: vitest run
    depends_on: [typecheck]
    timeout: 300 # optional; overrides the top-level timeout
    run_if_changed: ["src/**", "!src/generated/**"] # optional
  - name: example
    command: pnpm install --frozen-lockfile && pnpm test
    copy: examples/app # optional; runs in a fresh copy of just this folder
  - name: build
    command: act -j build # runs a GitHub Actions job locally; needs Docker
```

`depends_on` names the Checks this one needs finished first. A Check starts once every dependency has passed. Each Check runs at most once per Run, and posts one `pending` and one final status. If a dependency fails, times out, or is itself blocked, the Check doesn't run: its line reads `blocked  depends on <names>` and it posts `failure` with description `not run; depends on <names>`. Every `depends_on` name must exist in the file, no Check may depend on itself, and cycles are rejected.

A Check that exceeds its timeout is killed and fails; its line shows `timeout` in place of an exit code. A top-level `jobs` caps how many Checks run at once; `--jobs` overrides it, and without either every ready Check runs at once.

`run_if_changed` is an optional non-empty list of GitHub Actions-style path globs. The Check runs only when a changed file matches; patterns beginning with `!` exclude paths after inclusions. Globs match dotfiles, such as `.github/**`. A path-skipped Check prints `skipped  no matching changes` and posts a successful status with that description. Changes are computed from the merge base with `origin/<default-branch>` without fetching; if no merge base exists, every Check runs.

`copy` is an optional folder path, relative to the repository root. Before the command starts, lapdog extracts that folder as committed at the tested commit (`git archive <sha>:<path>`) into a fresh temporary directory and runs the command there. The copy holds only the folder's committed files: no ignored files such as `node_modules` or build output, and nothing from the rest of the repository, so the Check proves the folder works on its own. When the Check passes, the copy is deleted. When it fails or times out, the copy is kept and the last line of its log reads `lapdog: copy of <path> kept in <dir>`. A path that doesn't exist at the commit, or names a file, fails the Check without running its command. Absolute paths and `..` are rejected as invalid configuration.

Every Check's command, copied or not, runs with `LAPDOG_ROOT` set to the repository's root, so a copied Check can still reach scripts in the worktree, for example `node "$LAPDOG_ROOT/scripts/check.mjs"`.

An invalid file exits 1 with one line per problem, each naming its location and the fix:

```console
$ lapdog checks
error: lapdog.yml is invalid
checks[0].command: has no command; add one, e.g. command: pnpm test
```

The v0.1.0 form — `checks` as a map of name to command — is no longer accepted:

```console
$ lapdog checks
error: lapdog.yml: checks must be a list; see usage.md for the list form
```

---

## Output

- **stdout:** one line per Check — passed, failed, skipped, or blocked — a preview of each failed Check's output, and a totals line. The line shapes are stable: new fields may be added, and existing ones are never renamed or removed.
- **stderr:** progress (`pushing…`, `running unit…`) and errors.
- **Logs:** every Check's full output is saved to `.git/lapdog/attachments/checks/<id>/<check>.log` and is never committed. When logged in (`lapdog auth login`), `lapdog checks` also uploads the Run and its logs (kept for 30 days, up to 10 MB per log) unless `--no-upload` is passed.

The Runner never prompts. If `git push` would ask for credentials, it fails at once with an error instead.

---

## One `lapdog checks` Run at a time

The Runner takes a file lock before a Run starts and holds it until the Run exits, so two Runs — for example from two worktrees of the same repository — never overlap. A second Run prints `another lapdog Run holds <path>; waiting…` on stderr and starts when the first finishes.

The lock is an advisory `flock` on `~/.cache/lapdog.lock`. `$LAPDOG_LOCK` moves it — set it per repository to serialize only that repository's worktrees. `--lock <path>` overrides the env var, and `--no-lock` runs without waiting. The lock releases when the Run exits, even after a crash or SIGKILL. Without `flock` on PATH — macOS and Windows don't ship it — the Run proceeds unlocked. Ctrl-C while waiting exits 130 and leaves the other Run alone.

---

## Run from a GitHub Actions workflow

`lapdog checks --from-workflow <path>` runs a repository's own GitHub Actions workflow in Docker through [nektos/act](https://nektosact.com) (`>= 0.2.99`), with no `lapdog.yml`.

```console
$ lapdog checks --from-workflow .github/workflows/ci.yml
pulling catthehacker/ubuntu:act-latest (first run only)
ci.yml/lint        passed  41s
ci.yml/test        passed  182s
ci.yml/build       passed  55s
ci.yml/e2e         not run  needs secret DATABASE_URL
ci.yml/macos-test  not run  runs-on macos-latest

posted 3 Commit Statuses to rin/parser a41e0d7; all 3 Checks passed, 2 not run
```

- **Preflight:** requires a Clean Tree, `gh` auth, `docker info`, and `act >= 0.2.99`. Missing `docker` or `act` exits 1 with an install hint before pushing or posting. Required Docker images (`catthehacker/ubuntu:act-latest` and any `services:`/`container:` images) are pulled before any Check starts.
- **Scan:** lapdog parses the workflow YAML before running `act`. Jobs that use macOS or Windows runners (directly, in an array, or via a matrix), reference `secrets.X` other than `GITHUB_TOKEN`, exclude forks in `if:`, or `needs:` a Not Run job are marked `not run` with a reason and removed from the trimmed workflow copy.
- **Naming:** runnable jobs are named `<workflow file>/<job id>` and post `lapdog/<workflow file>/<job id>`. Logs go to `.git/lapdog/attachments/checks/<id>/<workflow file>/<job id>.log`.
- **Not Run:** Not Run jobs post no Commit Status and do not change the exit code. Their reasons are saved locally and shown in PR comments and `lapdog share --markdown`.
- **Single act process:** one `act` process runs all planned jobs against a trimmed copy of the workflow in `/tmp/lapdog/<repo>` (deleted after the Run), with `--container-daemon-socket -` and no `GITHUB_TOKEN`. `--jobs` maps to `act --concurrent-jobs`, `--only` and reuse work identically to `lapdog.yml`, and jobs without `timeout-minutes` default to 30 minutes.

---

## Run all Checks

The Runner pushes first, then posts a `pending` Commit Status (`running…`) for every Check about to run — so the PR shows the Run in progress — then runs the Checks — a Check with `depends_on` starts once its dependencies have passed; independent Checks run in parallel, all of them at once by default, or up to the `jobs` value in `lapdog.yml` or `--jobs N` at a time — and posts every result, even after one fails. Check lines print in `lapdog.yml` list order once every Check has finished, so stdout stays stable while Checks interleave; live progress (`running lint…`) goes to stderr. The samples below show stdout and stderr together, as a terminal does.

```console
$ lapdog checks
pushed feature/login to origin (3f9c2ab)
lint       passed   4s
typecheck  passed  11s
unit       failed   7s  exit 1
build      passed  52s

unit output (last 1,500 of 8,432 chars):
 FAIL  src/login.test.ts > rejects empty password
   expected 400, received 200
full log: .git/lapdog/attachments/checks/58601060-362c-4a2a-a1a3-f193fd920e0e/unit.log

posted 4 Commit Statuses to 3f9c2ab; 1 of 4 Checks failed
$ echo $?
1
```

A failed Check's preview keeps the end of its output, where failures appear. A short log is shown whole, with no "last N chars" note. On a new branch with no upstream, the Runner sets `origin/<branch>` as the upstream.

On GitHub, the PR shows:

```
✓ lapdog/lint        passed in 4s
✓ lapdog/typecheck   passed in 11s
✗ lapdog/unit        failed in 7s (exit 1)
✓ lapdog/build       passed in 52s
```

Reviewers see only pass/fail.

---

## Checks with dependencies

A Check whose dependency failed, timed out, or was itself blocked doesn't run. Its line names every direct dependency that did not pass, in `depends_on` order:

```console
$ lapdog checks
pushed feature/login to origin (3f9c2ab)
lint       passed   4s
typecheck  passed  11s
unit       failed   7s  exit 1
build      blocked  depends on unit

unit output (last 1,500 of 8,432 chars):
 FAIL  src/login.test.ts > rejects empty password
   expected 400, received 200
full log: .git/lapdog/attachments/checks/58601060-362c-4a2a-a1a3-f193fd920e0e/unit.log

posted 4 Commit Statuses to 3f9c2ab; 2 of 4 Checks failed
$ echo $?
1
```

The blocked Check posts `failure` with description `not run; depends on unit`, the Run exits 1, and fixing the failure and committing reruns both.

---

## Re-run after a fix

A new commit is a new SHA, so every Check runs again.

```console
$ git commit -am "Reject empty password"
$ lapdog checks
pushed feature/login to origin (8d41e07)
lint       passed   4s
typecheck  passed  10s
unit       passed   7s
build      passed  49s

posted 4 Commit Statuses to 8d41e07; all 4 Checks passed
```

## Re-run on the same commit

Signed in, `checks` and `run` look for earlier results in your Workspace’s Cloud Store. Signed out, they use the Local Store on this machine. A signed-in rerun cannot reuse a result that stayed local after `--no-upload` or a failed upload.

Lapdog reuses the latest passing, failed, timed-out, or path-skipped result for each `lapdog/<check>` context on this commit. A blocked result is reusable while all named dependencies are still failed or blocked and none is scheduled to run. Pending and interrupted Checks and Checks with runner errors run again.

```console
$ lapdog checks
lint   passed  4s  reused, 2h ago by sam
unit   failed  7s  exit 1, reused, 2h ago by sam
build  blocked  depends on unit, reused
0 Checks run on a41e0d7; 1 failed, 1 blocked. --force runs them again
```

A reused failure still exits 1. Lapdog previews the stored log when available. If every result is reused, lapdog leaves Commit Statuses and the PR comment alone.

Use `--force` to rerun selected Checks. Path filters still apply.

---

## Run a subset of Checks

`--only` takes a comma-separated list of Check names and runs only those Checks plus every Check they depend on, transitively. Preflight and the push are unchanged. A Check that is not selected is neither run nor posted: its Commit Status from an earlier Run, if any, stands. Result reuse applies to the selected Checks, and `--force` combines with `--only` (`lapdog checks --only unit --force`). One exception: when a selected Check must run, its dependencies rerun even if they already passed on this SHA — their build output may not exist in this working tree.

```console
$ lapdog checks --only unit
pushed feature/login to origin (3f9c2ab)
unit  passed   7s

posted 1 Commit Status to 3f9c2ab; all 1 Checks passed
```

The totals line and the posted-statuses line count only the selected Checks, not the whole config:

```console
$ lapdog checks --only lint,unit
pushed feature/login to origin (3f9c2ab)
lint  passed   2s  reused
unit  failed   7s  exit 1
...
posted 1 Commit Status to 3f9c2ab; 1 of 2 Checks failed
```

If every named Check already passed on this commit, nothing runs and the Runner exits 0:

```console
$ lapdog checks --only lint,unit
feature/login already up to date on origin (3f9c2ab)
0 Checks run on 3f9c2ab; 2 passed. --force runs them again
```

---

## Interrupting a Run

Ctrl-C (SIGINT), SIGTERM, or SIGHUP kills the running Checks and posts an `error` Commit Status with description `interrupted` for each unfinished Check whose pending status was posted. Completed Checks receive their final result. A signal during final posting lets those posts finish. In each case the Runner exits 130. SIGKILL, a crash, or power loss cannot post `interrupted`, so a Check stays `running…` on GitHub; run `lapdog checks` again to rerun it. Never post Commit Statuses by hand.

See the [Run rules](run-rules.md) for the order in which selection, skips, dependencies, and status posts are applied.

---

## Errors

Each error is one line naming what failed, followed by the command that fixes it. Nothing is pushed, run, or posted when the Runner refuses to start.

| Situation                           | Error                                                                                                        | Exit      |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------ | --------- |
| Not a Clean Tree                    | `error: 2 uncommitted changes (src/login.ts, notes.txt); run git commit or git stash, then lapdog checks`    | 1         |
| On the default branch               | `error: on default branch main; run git switch -c <branch>, then lapdog checks`                              | 1         |
| Push rejected                       | `error: push of feature/login rejected, origin has newer commits; run git pull --rebase, then lapdog checks` | 1         |
| Push needs credentials              | `error: push to origin needs credentials; run gh auth setup-git, then lapdog checks`                         | 1         |
| `--no-push`, commit not on GitHub   | `error: 3f9c2ab is not on GitHub; run lapdog checks without --no-push`                                       | 1         |
| No GitHub token                     | `error: no GitHub token; run gh auth login, then lapdog checks`                                              | 1         |
| Invalid `lapdog.yml`                | `error: lapdog.yml is invalid`<br>`checks[0].command: has no command; add one, e.g. command: pnpm test`      | 1         |
| `lapdog.yml` in the v0.1.0 map form | `error: lapdog.yml: checks must be a list; see usage.md for the list form`                                   | 1         |
| Unknown option                      | `error: unknown option '--forse'`                                                                            | 2         |
| Unknown `--only` name               | `error: unknown Check "verfy" for --only; Checks: lint, audit, verify, build, browser-smoke`                 | 2         |
| Invalid `--jobs` value              | `error: invalid value "0" for --jobs; use a positive integer, such as --jobs 4`                              | 2         |
| `--lock` without a path             | `error: option '--lock <path>' argument missing`                                                             | 2         |
| `--lock` with `--no-lock`           | `error: use --no-lock or --lock, not both`                                                                   | 2         |
| Lock folder not writable            | `error: cannot create the folder for the lock file <path>; set --lock or LAPDOG_LOCK to a writable path`     | 1         |
| Extra argument                      | `error: too many arguments for 'checks'. Expected 0 arguments but got 1: unit.`                              | 2         |
| Upload login expired (401)          | `warning: lapdog login expired; run lapdog auth login to upload logs` (stderr)                               | unchanged |
| Upload failed                       | `warning: could not upload logs (<reason>); local logs: <paths>` (stderr)                                    | unchanged |
| One or more log PUTs failed         | `warning: could not upload logs for <checks>; local logs: <paths>` (stderr)                                  | unchanged |

The Runner never force-pushes. A rejected push is the Author's to resolve.

No PR is needed. Commit Statuses attach to the commit and appear once a PR is opened on it.

---

## Exit codes

| Code  | Meaning                                                                              |
| ----- | ------------------------------------------------------------------------------------ |
| `0`   | Every Check passed, was path-skipped, or was not run.                                |
| `1`   | A Check failed or was blocked, or the Run could not start. The output says which.    |
| `2`   | Unknown option or extra argument. Nothing ran.                                       |
| `130` | Interrupted (SIGINT/SIGTERM/SIGHUP); unfinished Checks posted `error`/`interrupted`. |

---

## `lapdog checks --help`

```console
$ lapdog checks --help
Usage: lapdog checks [options]

Push the current branch, run every Check in lapdog.yml (or a GitHub Actions
workflow with --from-workflow), and post one Commit Status (lapdog/<check>)
per Check to the pushed commit on GitHub.
Each Check posts pending ("running…") while it runs, then its final state.
A Check with depends_on starts once its dependencies have passed; one whose
dependency failed is blocked and reports what it depends on. A Check with
run_if_changed runs only when changed files match its GitHub Actions-style globs;
use ! patterns for exclusions. Prints one line
per Check in config order; logs go to .git/lapdog/attachments/checks/<id>/.

Options:
  --from-workflow <path>  run jobs from a GitHub Actions workflow file
                          through act instead of lapdog.yml
  --force                 run every Check, even ones with results on this
                          commit (default: reuse them; path filters still apply)
  --only <names>          run only the named Checks plus what they depend on,
                          comma-separated; the rest keep their Commit Statuses
                          from earlier Runs
  --no-push               don't push; HEAD must already be on GitHub (default: push)
  --no-upload             don't upload the Run and logs when logged in
  -j, --jobs <N>          run up to N Checks at once (default: the jobs value in
                          lapdog.yml, or all Checks at once)
  --lock <path>           take this lock file so only one Run happens at a time;
                          a Run waits its turn (default: $LAPDOG_LOCK, or
                          ~/.cache/lapdog.lock)
  --no-lock               don't wait for a lock; run alongside other Runs
  -V, --version           print the version
  -h, --help              print this help

Examples:
  lapdog checks                                          run after each commit
  lapdog checks --from-workflow .github/workflows/ci.yml run a GitHub Actions workflow via act
  lapdog checks --force                                  re-run everything, e.g. to rule out a flaky pass
  lapdog checks --only unit                              run one Check, e.g. after fixing a failure
  lapdog checks --no-push                                the commit was already pushed some other way
  lapdog checks --jobs 1                                 run Checks one at a time, e.g. if they conflict
  lapdog checks --no-lock                                don't wait for another Run to finish

Exit codes:
  0    every Check passed, was path-skipped, or was not run
  1    a Check failed or was blocked, or the Run could not start
  2    unknown option or argument
  130  interrupted (Ctrl-C, SIGTERM, or SIGHUP): running Checks are killed and the
       unfinished ones post error/interrupted
```

`lapdog --version` prints only the version.

---

## Not yet decided

- **Streaming:** only failed Checks' output is shown, after the summary, rather than all output live.
- **`--force-with-lease`:** an opt-in force-push for Authors who amend or rebase.

## Storybook screenshots

Run `lapdog screens` on a pushed PR branch to compare committed revisions and publish PNGs to GitHub. When signed in, Lapdog also uploads the report and screenshots to your personal workspace and links the interactive comparison in the comment. Only you can open that view. Screenshots expire after 30 days. Images over 10 MB are skipped for cloud upload. Cloud upload failures leave GitHub publishing enabled.

Use `--no-upload` to publish only to GitHub. Use `--dry-run` to write a local report without fetching or publishing. The default dry-run base uses the local `origin/main` tracking ref. Pass `--base <ref>` to choose another revision.

---

## `lapdog share`

Share the latest Checks, command Runs, and Screens for a commit with a link.

`lapdog share [--commit <ref>] [--force] [--json | --markdown]`

When signed in, `lapdog share` reuses your live Share for the same Workspace, repo, and commit, keeping its expiry, and uploads anything the Workspace still lacks. Pass `--force` to create a new link. Signed out, every call creates a new 72-hour Temporary Link and prints a private claim URL. Use `lapdog share list` and `lapdog share revoke <link>` to manage signed-in links.
