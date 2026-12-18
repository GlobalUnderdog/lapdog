# Check states

A Check goes through one lifecycle per Run, but the code names it three ways: the scheduler's phase (`src/checks/schedule.ts`), the stored outcome (`src/core/outcomes.ts`), and the Commit Status that GitHub shows (`src/checks/outcome.ts`, `src/core/status.ts`, `src/lib/github.ts`). This table lines them up. The [Run rules](run-rules.md) give the order in which they apply.

| Check state  | Scheduler phase  | Stored outcome  | Commit Status `lapdog/<check>`                                    | When                                                                                                                                                                            |
| ------------ | ---------------- | --------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Not selected | —                | —               | Unchanged                                                         | `--only` left it out, and no selected Check depends on it.                                                                                                                      |
| Reused       | —                | Earlier outcome | Unchanged                                                         | The latest result on this commit is eligible for reuse. A blocked result remains eligible while its named dependencies are failed, timed out, or blocked and none is scheduled. |
| Path-skipped | —                | `path-skipped`  | `success`, "no matching changes"                                  | No changed path matches `run_if_changed`, and no Check that runs depends on it.                                                                                                 |
| Waiting      | —                | —               | Unchanged                                                         | It will run, but a dependency has not finished.                                                                                                                                 |
| Announcing   | `announcing`     | —               | `pending`, "running…" (request in flight)                         | Every dependency passed.                                                                                                                                                        |
| Announced    | `announced`      | —               | `pending`, "running…"                                             | Its pending request settled, posted or not. It waits for a job slot.                                                                                                            |
| Running      | `running`        | —               | `pending`, "running…"                                             | Its command is running.                                                                                                                                                         |
| Passed       | `passed`         | `passed`        | `success`, "passed in Ns"                                         | The command exited 0.                                                                                                                                                           |
| Failed       | `failed`         | `failed`        | `failure`, "failed in Ns (exit N)"                                | The command exited non-zero.                                                                                                                                                    |
| Timed out    | `failed`         | `timed-out`     | `failure`, "failed in Ns (timeout)" or `error`, "timed out in Ns" | The command or workflow backstop timed out.                                                                                                                                     |
| Error        | —                | `error`         | `error`, "act exited without a result"                            | A `--from-workflow` job finished without reporting a result.                                                                                                                    |
| Blocked      | `blocked`        | `blocked`       | `failure`, "not run; depends on a, b"                             | A direct dependency failed or was blocked.                                                                                                                                      |
| Not Run      | —                | —               | None posted                                                       | `--from-workflow` left the job out because it needs a secret, macOS/Windows runner, excludes forks, or depends on a Not Run job.                                                |
| Interrupted  | Scheduling stops | —               | `error`, "interrupted"                                            | A signal arrived after its pending status was posted and before it finished.                                                                                                    |

## Transitions

```text
waiting → announcing → announced → running → passed | failed
waiting → blocked
announcing | announced | running → interrupted   (only if its pending status was posted)
```

Passed, failed, timed-out, and blocked are final within a Run. An eligible stored result takes precedence over a path mismatch. A scheduled Check runs its dependencies again so their output is available locally. A path skip posts success only when the latest stored result is not already `path-skipped`.

## What GitHub cannot tell apart

- **Green has three causes.** A `success` Commit Status means the Check passed in this Run, was path-skipped in this Run, or was reused from an earlier Run. Read the description to tell them apart.
- **A leftover `pending` means the Run died.** SIGKILL, a crash, power loss, or a second signal can exit before the final post, leaving "running…". The next Run consults the Store to decide reuse. A Check with a missing result, a stored `error` or an incomplete workflow timeout runs again.
