# Run rules

The [Check states](check-states.md) page lists every state a Check passes through and the Commit Status each one posts.

## Locking

1. Unless `--no-lock` is set, the Runner takes the lock file — `--lock <path>`, else `$LAPDOG_LOCK`, else `~/.cache/lapdog.lock` — before the Clean Tree check and holds it until the Run exits. A second Run waits its turn and says so on stderr.
2. Without `flock` on PATH the Run proceeds unlocked. `--lock` and `--no-lock` together exit 2 before anything runs.

## Planning

The Runner applies these rules in order and keeps Checks in `lapdog.yml` list order.

1. Select all Checks by default. With `--only`, select the named Checks and their transitive dependencies.
2. Reuse the latest result in the Store for each Check on this SHA unless `--force` is set. A blocked result is eligible only if all the dependencies it names still have failed or blocked results. Missing, pending, interrupted and error results run again.
3. For each remaining Check with `run_if_changed`, skip it if the diff contains no matching path. For each path, the last matching glob wins. A leading `!` excludes the path. When the diff is unavailable, the Check remains eligible.
4. Restore every transitive dependency of a Check that will run. Dependencies override both skip rules because the current worktree may need their output.
5. Reconsider blocked results when a named dependency is scheduled. Add eligible Checks and their dependencies until the run set stops growing.
6. Send only the remaining Checks to the scheduler. A path-skipped Check stays skipped even if a dependency subsequently fails.

## Scheduling

1. A Check is ready when every dependency has passed. Start pending status requests for all ready Checks concurrently.
2. Visit ready Checks in config order. Start each Check once its pending request settles, even if the request failed, and a job slot is free. The default has no job limit. The config's `jobs` value or `--jobs` sets one.
3. A Check that becomes ready while pending requests are in flight can announce immediately. Each Check announces and starts at most once.
4. If any dependency fails, the Check is blocked and never announces or starts. Blocking propagates through dependencies. A blocked result lists every direct dependency that finished failed or blocked, in `depends_on` order.

## Results and Commit Statuses

1. Print results in config order and count the selected Checks in the totals. If every result is reused, print the zero-run summary and leave the existing statuses and PR comment in place.
2. Post each completed Check’s result while other Checks are still running. A pass posts success. A command failure, timeout, or blocked Check posts failure with its reason. Post blocked results and path skips after scheduling ends. Wait for all final posts before exiting.
3. If any final post succeeds, print how many statuses were posted. The Check totals reflect the Run's results even when only some of the posts succeeded.
4. Exit 1 if a Check failed or was blocked, including reused results, or if any pending or final status post failed. Otherwise exit 0.

## Interruptions

1. On the first signal during execution, stop scheduling and terminate running Checks. Let all in-flight pending requests settle before posting replacements.
2. Let final posts for completed Checks finish and mark each remaining successfully announced Check as interrupted. Shutdown shares one 10-second budget measured from the first signal. Exit 130.
3. A signal during final posting lets those posts finish before exiting 130. A second signal cancels in-flight GitHub requests and exits 130 immediately.
