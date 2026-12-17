<div align="center">

# lapdog

[![CI](https://github.com/GlobalUnderdog/lapdog/actions/workflows/ci.yml/badge.svg)](https://github.com/GlobalUnderdog/lapdog/actions/workflows/ci.yml)
[![Release](https://img.shields.io/badge/release-v2.0.0-blue)](https://github.com/GlobalUnderdog/lapdog/releases)
[![Node](https://img.shields.io/badge/node-%3E%3D22.12-brightgreen)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

</div>

## Cloud CI throttles your agents and burns through your credits.

Your agents already ran the tests locally, yet the PR sits idle in a GitHub runner queue waiting to run them again.

`lapdog` runs a pull request's checks on the Author's own machine instead and posts each result to GitHub as a Commit Status (`lapdog/<check>`). Your `main` branch keeps its normal cloud CI as the neutral authority.

Works with any repository that uses GitHub pull requests.

## Install

Requires [Node.js 22.12+](https://nodejs.org) and Git. Running checks and publishing screenshot reports also requires an authenticated [GitHub CLI](https://cli.github.com).

Add it as a dev dependency, so the version is pinned in the project next to its `lapdog.yml`, and install the `lapdog` skill, which teaches your coding agent when and how to run it:

```sh
# pnpm
pnpm add -D github:GlobalUnderdog/lapdog#v2.0.0
pnpm dlx skills add GlobalUnderdog/lapdog --skill lapdog

# npm
npm i -D github:GlobalUnderdog/lapdog#v2.0.0
npx skills add GlobalUnderdog/lapdog --skill lapdog

# bun
bun add -D github:GlobalUnderdog/lapdog#v2.0.0
bunx skills add GlobalUnderdog/lapdog --skill lapdog
```

From the release after 2.0.0, `lapdog init --install-skill` installs the skill for you, writes `lapdog.yml` from your `package.json` scripts, and prints what is left to do.

```sh
$ pnpm exec lapdog --version   # or: npx lapdog --version, bunx lapdog --version
2.0.0
```

For one-off runs use `npx github:GlobalUnderdog/lapdog#v2.0.0 checks`, `pnpm dlx`, or `bunx`; pin a tag for repeatability, because `pnpm dlx` and `bunx` cache the moving `#release` ref.

`main` carries source only; installs come from the [`release`](https://github.com/GlobalUnderdog/lapdog/tree/release) branch and its tags.

### Upgrading to 2.0

Install the `lapdog` package and skill, rename your config to `lapdog.yml`, and update scripts to invoke `lapdog checks`. Use the `LAPDOG_` prefix for environment variables and update any required GitHub status checks to `lapdog/<check>`.

## Run checks

Commit, then run `lapdog checks`.

```console
$ lapdog checks
pushed feature/login to origin (3f9c2ab)
lint       passed   4s
typecheck  passed  11s
unit       failed   7s  exit 1
build      passed  52s

unit output (last 1,500 of 8,432 chars):
 ...
full log: .git/lapdog/attachments/checks/58601060-362c-4a2a-a1a3-f193fd920e0e/unit.log

posted 4 Commit Statuses to 3f9c2ab; 1 of 4 Checks failed
```

Each run: verify the working tree is clean, push the current branch, post a `pending` (`running…`) Commit Status for every Check about to run, run every Check from `lapdog.yml` — a Check with `depends_on` starts once its dependencies pass; the rest run in parallel (each killed after its timeout) — and post one Commit Status per Check. The PR then shows:

```
✓ lapdog/lint        passed in 4s
✓ lapdog/typecheck   passed in 11s
✗ lapdog/unit        failed in 7s (exit 1)
✓ lapdog/build       passed in 52s
```

Run a subset with `--only`; Checks you don't name are neither run nor posted, so their statuses from earlier Runs stand — but named Checks bring every Check they depend on:

```console
$ lapdog checks --only unit
pushed feature/login to origin (3f9c2ab)
unit  passed   7s

posted 1 Commit Status to 3f9c2ab; all 1 Checks passed
```

In a repository without `lapdog.yml`, run its GitHub Actions workflow directly in Docker through [nektos/act](https://nektosact.com) (`>= 0.2.99`):

```console
$ lapdog checks --from-workflow .github/workflows/ci.yml
ci.yml/lint        passed  41s
ci.yml/test        passed  182s
ci.yml/e2e         not run  needs secret DATABASE_URL
ci.yml/macos-test  not run  runs-on macos-latest

posted 2 Commit Statuses to rin/parser 3f9c2ab; all 2 Checks passed, 2 not run
```

Each runnable job becomes a Check (`lapdog/<workflow file>/<job id>`). Jobs that need secrets (other than `GITHUB_TOKEN`), macOS/Windows runners, or exclude forks are marked `not run` with their reason and post no Commit Status.

Checks are declared in `lapdog.yml` at the repository root, as a list:

```yaml
timeout: 60 # seconds per Check; default 60
jobs: 3 # Checks at once; default all at once
checks:
  - name: lint
    command: pnpm lint
  - name: typecheck
    command: pnpm typecheck
  - name: unit
    command: vitest run
    depends_on: [typecheck] # optional; waits for typecheck to pass
  - name: build
    command: act -j build # run a GitHub Actions job locally; needs Docker
    timeout: 300 # overrides the top-level timeout
    run_if_changed: ["src/**", "!src/generated/**"] # optional path filter
  - name: example
    command: pnpm install --frozen-lockfile && pnpm test
    copy: examples/app # optional; runs in a fresh copy of just this folder
```

A Check whose dependency failed, timed out, or was itself blocked doesn't run: it prints `blocked  depends on <names>` and posts `failure` with description `not run; depends on <names>`. An optional `run_if_changed` list uses GitHub Actions-style globs; `!` patterns exclude paths after inclusions. A Check with no matching changed files prints `skipped  no matching changes` and posts success. An optional `copy` folder runs the Check in a fresh temporary copy of only that folder's committed files at the tested commit, deleted when it passes and kept (its path printed in the log) when it fails. Every Check gets `LAPDOG_ROOT`, the repository root.

Key design choices, one line each:

- **Your `gh` token, no shared secret.** Statuses post through the Commit Statuses API with the login you already have; no GitHub App private key to distribute.
- **Logs stay local, with optional cloud upload.** Full output always lives in `.git/lapdog/attachments/checks/`. When logged in with `lapdog auth login`, `lapdog checks` uploads the Run and logs unless `--no-upload` is passed. Automatic uploads from private repos require the lapdog GitHub App.
- **Never force-pushes.** A rejected push is the Author's to resolve; nothing runs, nothing is posted.
- **Idempotent.** Checks reuse their latest final result on the same commit, including failures. Use `--force` to retry, or `--only <names> --force` to retry a subset. Path filters still apply.
- **Dependency-aware.** `depends_on` orders Checks; a failed dependency blocks its dependents (`blocked  depends on <names>`), and a Check that must run reruns its dependencies even if they already passed.
- **One Run at a time.** A `flock` (default `~/.cache/lapdog.lock`; `$LAPDOG_LOCK`/`--lock` move it, `--no-lock` skips) makes concurrent Runs — two worktrees of the same repo, say — wait their turn; it releases on crash or SIGKILL.
- **Interruptible.** SIGINT/SIGTERM/SIGHUP kills the running Checks, posts `error`/`interrupted` for the unfinished ones, and exits 130; results already posting stand.
- **Trust, not enforcement.** Any Author with write access can post any status — this is a team-trust tool, which is why `main` stays on cloud CI.

Full behavior — every option, the error table, exit codes — is specified in the [usage contract](docs/context/usage.md); the reasoning behind the architecture is in the [context doc](docs/context/base.md).

## Record a one-off command

Run `lapdog run --name migrate -- pnpm db:migrate --dry-run` to store a local result. Run `lapdog run --name migrate` to reuse it, or `lapdog run --commit <ref> --name migrate --force` to replay it and compare outcomes. HEAD requires a clean tree. Use `--status` to publish the result to GitHub. When signed in, fresh runs also upload their record and output log unless `--no-upload` is passed.

## Share a commit

```sh
lapdog share                       # latest Checks, Runs, and Screens for HEAD
lapdog share --commit 3f9c2ab --json
lapdog share --force               # create a new link instead of reusing the live one
lapdog share list
lapdog share revoke Pf7
```

The link shows the latest result of each Check, the latest command Run of each name, and the latest Screens comparison for the commit. Reruns uploaded to the same workspace appear on the same link. Signed in, `lapdog share` reuses your live link for the commit (keeping its expiry); pass `--force` to create a new link. Review logs and screenshots for secrets before sharing. Anyone with the link can open it unless the GitHub App covers a private repo, in which case readers must sign in with GitHub.

Signed out, you get a 72-hour link and a **private claim URL**. Keep the claim URL and JSON output to yourself. Anyone with the claim URL can delete the results or sign in to move them into their personal workspace for 30 days. Claiming keeps the view URL and includes your existing results for the same commit.

Signed in, links follow workspace retention. Use the URL or the prefix from `share list` to revoke a link. API keys need both `records:read` and `records:write`.

## Compare Storybook screenshots

When signed in, publishing also links to a private hosted comparison with a highlighted diff, side-by-side images, and a slider. Use `--no-upload` to skip Lapdog Cloud and keep GitHub attachments.

`lapdog screens` compares screenshots across committed Git revisions. Install Chromium once,
then write a local Markdown report with before, after, and diff images.

```sh
pnpm exec lapdog screens --install-browser
pnpm exec lapdog screens --dry-run --out ./visual-diff-report
```

Use `--with-deps` during browser installation if Linux system libraries are
missing. The default comparison uses `HEAD` and its merge base with
`origin/main`. Use `--base <ref>` and `--head <ref>` to choose revisions.
The command builds each revision in a separate Git worktree. The build must
produce a static Storybook with `index.json` and `iframe.html`.

For a pnpm workspace with Storybook under `apps/web`:

```sh
pnpm exec lapdog screens --dry-run --out ./visual-diff-report \
  --storybook-config apps/web/.storybook \
  --storybook-output apps/web/dist/storybook \
  --install-command 'pnpm install --frozen-lockfile' \
  --build-command 'pnpm --dir apps/web build-storybook'
```

To publish, push your branch, open a pull request, and rerun without
`--dry-run`. The command uploads PNGs as native GitHub attachments and
creates or updates a PR comment after all uploads succeed. Pass
`--pr <number>` to choose the pull request explicitly. Run
`lapdog screens --help` for all options.

Uploads require a credential with write access to the GitHub.com repository
and permission to upload attachments. The default GitHub Actions
`GITHUB_TOKEN` may be refused even with write access. Each PNG is limited to
10 MB. Attachments in public repositories are publicly accessible.

## Architecture

```text
src/
  main.ts    Commander CLI entry point
  auth/      login and session status commands
  checks/    Check planning, execution, and Commit Status reporting
  screens/   Storybook capture, comparison, and PR reporting
  core/      shared Commit Status rules and Ports types
  lib/       real Ports, configuration, locking, auth, and subprocess adapters
  cloud/     Cloud contract, HTTP client, and uploads
```

## Development

```sh
pnpm install
pnpm verify        # lint + typecheck + build + unit tests; run before review
pnpm test:e2e      # runs the local CLI and release suites
pnpm release check # build and validate the next release commit locally
```

- Unit tests are preferred and should be fast by mocking subprocess calls. They should be co-located with the feature they are testing.
- E2E tests use the actual CLIs and can set up a sample repository. Put them in [`e2e/`](e2e/).

Run `LAPDOG_GITHUB_E2E=1 pnpm test:e2e` to also push a throwaway branch and post real GitHub Commit Statuses.

Releases are automated: bump `version` in package.json and push to `main`; a workflow publishes and verifies the install nine ways. Never publish to the npm registry. See [AGENTS.md](AGENTS.md) for the full working agreement.

## License

[MIT](LICENSE) © 2026 tianhuil
