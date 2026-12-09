import { spawn, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
// LOCAL_CI_LOCK moves the default lock file; LOCAL_CI_LOCK_HELD marks the
// re-exec'd child so it does not take the lock again (and a Check that runs
// local-ci recursively does not deadlock on its own Run's lock).
export const LOCK_ENV = "LOCAL_CI_LOCK";
const LOCK_HELD_ENV = "LOCAL_CI_LOCK_HELD";
const QUEUED_AT_ENV = "LOCAL_CI_QUEUED_AT";
export function resolveLockPath(cliLock, env = process.env, home = homedir()) {
    // An empty env value means unset; --lock "" is rejected at parse time.
    const raw = cliLock ?? (env[LOCK_ENV] || "~/.cache/local-ci.lock");
    if (raw === "~")
        return home;
    return raw.startsWith("~/") ? join(home, raw.slice(2)) : raw;
}
// Resolves and creates the lock file's folder; a bad path fails before
// anything runs, with the fix in the message.
export function prepareLock(cliLock) {
    const lockPath = resolveLockPath(cliLock);
    try {
        mkdirSync(dirname(lockPath), { recursive: true });
    }
    catch {
        throw new Error(`error: cannot create the folder for the lock file ${lockPath}; set --lock or ${LOCK_ENV} to a writable path`);
    }
    return lockPath;
}
// POSIX single-quote escaping, for the trap wrapper below only.
function shq(value) {
    return `'${value.replaceAll("'", `'\\''`)}'`;
}
// Takes the Run's lock by re-execing this CLI under flock(1): flock holds
// the file lock while the child Runs and releases it even on a crash or
// SIGKILL, so only one Run happens at a time. Resolves (and the caller
// proceeds without a lock) when locking is off, when this process is
// already the re-exec'd child, or when no flock is on PATH (macOS,
// Windows). Exits the process with the child's exit code otherwise.
export async function lockAndReExec(args, options) {
    if (options.noLock)
        return;
    if (process.env[LOCK_HELD_ENV]) {
        const queuedAt = Number(process.env[QUEUED_AT_ENV]);
        delete process.env[QUEUED_AT_ENV];
        if (Number.isFinite(queuedAt) && queuedAt > 0) {
            const seconds = Math.max(0, (Date.now() - queuedAt) / 1000);
            console.error(`Run started after queueing for ${seconds.toFixed(1)}s.`);
        }
        return;
    }
    const lockPath = prepareLock(options.lock);
    // The probe doubles as the flock check: held lock or missing binary
    // both show up as a nonzero/failure result.
    const probe = spawnSync("flock", ["-n", lockPath, "true"], {
        stdio: "ignore",
    });
    if (probe.error)
        return; // no flock on PATH; Runs don't wait
    const queuedAt = probe.status === 0 ? undefined : Date.now();
    if (queuedAt !== undefined)
        console.error(`Another local-ci Run holds ${lockPath}. Your Run is queued and will start when the lock is available. (--no-lock skips the wait)`);
    const bin = fileURLToPath(new URL("../bin/local-ci.js", import.meta.url));
    // The wrapper ignores the Run's signals before exec, and ignored
    // dispositions survive exec, so flock outlives a forwarded signal and
    // keeps reaping the Run; the Run's own handlers (installed fresh in the
    // child) still receive it and honor the 130 contract.
    const command = [
        'trap "" INT TERM HUP',
        `exec flock ${shq(lockPath)} ${shq(process.execPath)} ${shq(bin)}${args.map((arg) => ` ${shq(arg)}`).join("")}`,
    ].join("; ");
    const child = spawn("sh", ["-c", command], {
        // Own process group, so a signal can reach the whole chain instead
        // of orphaning the Run while it still holds the lock.
        detached: true,
        stdio: "inherit",
        env: {
            ...process.env,
            [LOCK_HELD_ENV]: "1",
            [QUEUED_AT_ENV]: queuedAt?.toString(),
        },
    });
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
        process.on(signal, () => {
            try {
                if (child.pid)
                    process.kill(-child.pid, signal);
            }
            catch {
                child.kill(signal); // group gone; the child may still be alive
            }
        });
    }
    // Normal path: the Run finishes, close gives its exit code, and this
    // process exits with it. Spawn failure (sh missing between probe and
    // exec): resolve and let the caller Run unlocked.
    await new Promise((resolve) => {
        child.once("error", () => {
            child.removeAllListeners("close");
            resolve();
        });
        child.once("close", (code, signal) => process.exit(signal ? 130 : (code ?? 1)));
    });
}
