# Run rules

## Locking

1. Unless `--no-lock` is set, the Runner takes the lock file — `--lock <path>`, else `$LOCAL_CI_LOCK`, else `~/.cache/local-ci.lock` — before the Clean Tree check and holds it until the Run exits. A second Run waits its turn and says so on stderr.
2. Without `flock` on PATH the Run proceeds unlocked. `--lock` and `--no-lock` together exit 2 before anything runs.

## Planning

The Runner applies these rules in order and keeps Checks in `local-ci.yml` list order.

1. Select all Checks by default. With `--only`, select the named Checks and their transitive dependencies.
2. Skip a Check that already has a successful `local-ci/<check>` Commit Status on this SHA. `--force` bypasses this rule.
3. For each remaining Check with `run_if_changed`, skip it if the diff contains no matching path. For each path, the last matching glob wins. A leading `!` excludes the path. When the diff is unavailable, the Check remains eligible.
4. Restore every transitive dependency of a Check that will run. Dependencies override both skip rules because the current worktree may need their output.
5. Send only the remaining Checks to the scheduler. A path-skipped Check stays skipped even if a dependency subsequently fails.

## Scheduling

1. A Check is ready when every dependency has passed. Visit ready Checks in config order and settle one pending status post at a time.
2. Start a Check once its pending post settles and a job slot is free, even if the post failed. The default has no job limit; the config's `jobs` value or `--jobs` sets one. Already announced Checks that had to wait for a job slot are considered in config order after the current announcement pass.
3. A Check that becomes ready during a pending post is considered when the pass reaches it, or on the next pass if its position has already been visited. Each Check announces and starts at most once.
4. If any dependency fails, the Check is blocked and never announces or starts. Blocking propagates through dependencies. A blocked result lists every direct dependency that finished failed or blocked, in `depends_on` order.

## Results and Commit Statuses

1. Print results in config order and count the selected Checks in the totals. When every selected Check already passed, print the zero-run message and leave the existing statuses in place.
2. Post path skips as successes before the scheduled results. A pass posts success. A command failure, timeout, or blocked Check posts failure with its reason.
3. If any final post succeeds, print how many statuses were posted. The Check totals reflect the Run's results even when only some of the posts succeeded.
4. Exit 1 if a Check failed or was blocked, or if any pending or final status post failed. Otherwise exit 0.

## Interruptions

1. On the first signal during execution, stop scheduling and take a snapshot of completed Checks. Let the pending post in flight settle before replacing it, then terminate the running Checks.
2. In config order, post the snapshot's completed results and mark any remaining successfully announced Check as interrupted. The shutdown posts share one 10-second budget measured from the first signal. Exit 130.
3. A signal during final posting lets those posts finish before exiting 130. A second signal stops the in-flight command and exits 130 immediately.
