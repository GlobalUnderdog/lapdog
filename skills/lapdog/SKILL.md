---

name: lapdog
description: Runs a pull request's Checks on this machine with `lapdog checks` and posts each result to GitHub as a Commit Status. Use after committing on a PR branch in a repo with `lapdog.yml`, when a `lapdog/<check>` status failed, or when setting up Lapdog in a repo or adding or changing a Check.
---

# lapdog

`lapdog checks` pushes the current branch, runs every Check in `lapdog.yml`, and posts one Commit Status, `lapdog/<check>`, per Check to the pushed commit. It is installed as a dev dependency, so run it through the package manager: `pnpm exec lapdog checks` or `npx lapdog checks`.

## Set up a repo

Finish all of these after installing Lapdog, without waiting to be asked:

1. Read `package.json` and every workflow in `.github/workflows` that runs on pull requests or pushes.
2. Write `lapdog.yml` at the repository root, or complete the one already there. Add one Check for each command those jobs run to verify the code, including commands that are not `package.json` scripts. With no workflow, use the scripts that only verify, such as lint, type check, test, and build. Leave out dependency installs, and anything that cannot or should not run on this machine after each commit: deploys, publishes, and steps that need a CI secret. See [Add or change a Check](#add-or-change-a-check).
3. Commit it with the other setup changes on a feature branch.
4. Run `lapdog checks` and fix what fails until it exits 0.
5. Tell the user which workflow commands you left without a Check, and why.

## Run after each commit

```sh
git commit -am "Reject empty password"
pnpm exec lapdog checks
```

Exit 0 means every Check passed. Wait for the Run to finish: it exits once every Check has finished or hit its timeout.

## Fix a failed Check

1. Read the failure preview on stdout, or the full log it names: `.git/lapdog/attachments/checks/<id>/<check>.log`.
2. Fix the code and commit. A new commit is a new SHA, so every Check runs again.
3. Run `lapdog checks` again, or `lapdog checks --only <check>` to run that Check and the Checks it depends on.

## Add or change a Check

Edit `lapdog.yml` at the repository root, commit, and run `lapdog checks`:

```yaml
timeout: 600 # seconds per Check; optional; default 60
jobs: 3 # Checks at once; optional; default all at once
checks:
  - name: lint # posts Commit Status lapdog/lint
    command: pnpm lint
  - name: unit
    command: pnpm test
    depends_on: [lint] # optional; runs only after lint passes
    run_if_changed: ["src/**"] # optional; runs only when a matching file changed
  - name: example
    command: pnpm install --frozen-lockfile && pnpm test
    copy: examples/app # optional; runs in a fresh copy of only this folder's committed files
```

A `copy` Check runs outside the worktree; reach the repository's scripts through `$LAPDOG_ROOT`.

An invalid file exits 1 with one line per problem, each naming the fix.

## Gotchas

- **Commit first.** The Run needs a Clean Tree: any uncommitted or untracked file stops it before anything runs.
- **It pushes.** It pushes the current branch (never with force) and refuses to run on the default branch. Start on a feature branch: `git switch -c <branch>`.
- **It posts with your `gh` login.** Run `gh auth login` once on the machine.
- **Same commit, same results.** Final results on this SHA are reused, including failures. A reused failure still exits 1. Commit a fix or use `lapdog checks --only <name> --force` to retry a Check and its dependencies.
- **A killed Run leaves `running…`.** SIGKILL (tool aborts send it), a crash, or power loss cannot post `interrupted`, so the Check stays pending on GitHub. Run `lapdog checks` again: pending Checks rerun. Never post Commit Statuses by hand.
- **It waits its turn.** Runs serialize on a lock file — `~/.cache/lapdog.lock` by default; `$LAPDOG_LOCK` or `--lock` moves it, `--no-lock` skips the wait. Two worktrees running `lapdog checks` at once run one after the other; Ctrl-C while waiting exits 130 without touching the other Run.

Run `lapdog checks --help` for options, examples, and exit codes. The full behavior is in the [usage contract](https://github.com/GlobalUnderdog/lapdog/blob/main/docs/context/usage.md).

In a repo without `lapdog.yml`, run its GitHub Actions workflow through `act` (`>= 0.2.99`) and Docker with `lapdog checks --from-workflow .github/workflows/ci.yml`. Each runnable job posts `lapdog/<workflow file>/<job id>`, and jobs that need secrets, macOS/Windows runners, or exclude forks are reported as `not run` with their reason.

For one-off commands, use `lapdog run --name <name> -- <argv...>` on a clean tree. Look up a result with `lapdog run --name <name>`, or replay it with `lapdog run --commit <ref> --name <name> --force`. When signed in, fresh runs upload their record and output log unless `--no-upload` is passed.

To share a commit's results as a link, run `lapdog share` (or `lapdog share --commit <ref>`). When signed in, it reuses your live link for the commit and keeps its expiry; pass `--force` to create a new link.
