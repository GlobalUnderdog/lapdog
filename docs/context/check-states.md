# Check states

A Check goes through one lifecycle per Run, but the code names it three ways: the scheduler's phase (`src/checks/schedule.ts`), the Result status (`src/checks/checks.ts`), and the Commit Status that GitHub shows (`src/checks/outcome.ts`, `src/core/status.ts`, `src/lib/github.ts`). This table lines them up. The [Run rules](run-rules.md) give the order in which they apply.

| Check state    | Scheduler phase  | Result status    | Commit Status `lapdog/<check>`                    | When                                                                                                     |
| -------------- | ---------------- | ---------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Not selected   | —                | —                | Unchanged                                         | `--only` left it out, and no selected Check depends on it.                                               |
| Already passed | —                | `already-passed` | Unchanged; nothing posted                         | It has a `success` Commit Status on this commit, `--force` is off, and no Check that runs depends on it. |
| Path-skipped   | —                | `path-skipped`   | `success`, "no matching changes"                  | No changed path matches `run_if_changed`, and no Check that runs depends on it.                          |
| Waiting        | —                | —                | Unchanged                                         | It will run, but a dependency has not finished.                                                          |
| Announcing     | `announcing`     | —                | `pending`, "running…" (request in flight)         | Every dependency passed.                                                                                 |
| Announced      | `announced`      | —                | `pending`, "running…"                             | Its pending request settled, posted or not. It waits for a job slot.                                     |
| Running        | `running`        | —                | `pending`, "running…"                             | Its command is running.                                                                                  |
| Passed         | `passed`         | `passed`         | `success`, "passed in Ns"                         | The command exited 0.                                                                                    |
| Failed         | `failed`         | `failed`         | `failure`, "failed in Ns (exit N)" or "(timeout)" | The command exited non-zero or timed out.                                                                |
| Blocked        | `blocked`        | `blocked`        | `failure`, "not run; depends on a, b"             | A direct dependency failed or was blocked.                                                               |
| Interrupted    | Scheduling stops | —                | `error`, "interrupted"                            | A signal arrived after its pending status was posted and before it finished.                             |

## Transitions

```text
waiting → announcing → announced → running → passed | failed
waiting → blocked
announcing | announced | running → interrupted   (only if its pending status was posted)
```

Passed, failed, and blocked are final within a Run. A previous pass outranks a path mismatch, so a Check that is both is Already passed. A dependency of a Check that runs is never skipped; it runs again even if it already passed.

## What GitHub cannot tell apart

- **Green has three causes.** A `success` Commit Status means the Check passed in this Run, was path-skipped in this Run, or passed in an earlier Run and was left unchanged. Read the description to tell them apart.
- **A leftover `pending` means the Run died.** SIGKILL, a crash, power loss, or a second signal can exit before the final post, leaving "running…". The next Run treats `pending` and `error` as not passed and runs the Check again.
