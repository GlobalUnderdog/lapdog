import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { spawnTracked } from "./clis/process.js";
// LAPDOG_LOCK moves the default lock file; LAPDOG_LOCK_HELD marks the
// nested commands so a Check that runs lapdog recursively does not
// deadlock on its own Run's lock.
export const LOCK_ENV = "LAPDOG_LOCK";
const LOCK_HELD_ENV = "LAPDOG_LOCK_HELD";
export function resolveLockPath(cliLock, env = process.env, home = homedir()) {
    // An empty env value means unset; --lock "" is rejected at parse time.
    const raw = cliLock ?? (env[LOCK_ENV] || "~/.cache/lapdog.lock");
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
// A flock child holds the advisory lock while the CLI runs, signaled by
// an open stdin pipe. Closing it releases the lock even if the CLI crashes.
export async function acquireLock(options, signal, log, now) {
    if (options.noLock || process.env[LOCK_HELD_ENV])
        return;
    const lockPath = prepareLock(options.lock);
    const probe = await spawnTracked({
        argv: ["flock", "-n", "-E", "75", "--", lockPath, "true"],
        signal,
    }).result;
    signal.throwIfAborted();
    if (probe.error?.code === "ENOENT")
        return;
    if (probe.error)
        throw probe.error;
    if (probe.code !== 0 && probe.code !== 75)
        throw new Error(`cannot open lock file ${lockPath}`);
    const queuedAt = probe.code === 75 ? now().getTime() : undefined;
    if (queuedAt !== undefined)
        log(`Another lapdog Run holds ${lockPath}. Your Run is queued and will start when the lock is available. (--no-lock skips the wait)`);
    let ready = () => undefined;
    const locked = new Promise((resolve) => {
        ready = resolve;
    });
    const holder = spawnTracked({
        argv: [
            "flock",
            "--no-fork",
            "--",
            lockPath,
            "sh",
            "-c",
            "printf 'locked\n'; exec cat >/dev/null",
        ],
        input: "pipe",
        onData: (stream) => {
            if (stream === "stdout")
                ready();
        },
    });
    // Keep a diagnostic from the child on its result. A closed pipe can only
    // mean the holder exited, which is also reported by result.
    holder.child.stdin?.on("error", () => undefined);
    const cancel = () => holder.kill();
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted)
        cancel();
    const readyToRun = await Promise.race([
        locked.then(() => true),
        holder.result.then(() => false),
    ]);
    signal.removeEventListener("abort", cancel);
    signal.throwIfAborted();
    if (!readyToRun) {
        const { error } = await holder.result;
        throw error ?? new Error(`cannot acquire lock file ${lockPath}`);
    }
    process.env[LOCK_HELD_ENV] = "1";
    if (queuedAt !== undefined) {
        const seconds = Math.max(0, (now().getTime() - queuedAt) / 1000);
        log(`Run started after queueing for ${seconds.toFixed(1)}s.`);
    }
    return async () => {
        delete process.env[LOCK_HELD_ENV];
        holder.child.stdin?.end();
        await holder.result;
    };
}
