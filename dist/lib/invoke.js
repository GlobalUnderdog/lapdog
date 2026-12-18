import process from "node:process";
import { InvalidArgumentError, Option } from "commander";
import { UsageError } from "../core/command.js";
import { errorMessage, killInFlightCommands, waitForInFlightCommands, } from "./clis/process.js";
import { acquireLock } from "./lock.js";
import { realPorts } from "./ports.js";
export function lockOptions(command, { lock, noLock }) {
    if (lock !== undefined && noLock === false)
        command.error("error: use --no-lock or --lock, not both", { exitCode: 2 });
    return { lock, noLock: noLock === false };
}
export function configureLock(command) {
    return command
        .option("--lock <path>", "set the lock file path", (value) => {
        if (!value)
            throw new InvalidArgumentError("expected a lock file path");
        return value;
    })
        .addOption(
    // Keep both flags so the fallback path can distinguish no flag from --no-lock.
    Object.assign(new Option("--no-lock", "run without waiting for a lock"), {
        attributeName: () => "noLock",
    }));
}
const SHUTDOWN_MS = 10_000;
const EARLY_SHUTDOWN_MS = 3_000;
const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
export async function invoke(action, options) {
    const controller = new AbortController();
    let cleanup = options?.graceful
        ? () => Promise.resolve()
        : undefined;
    const ports = realPorts(controller.signal, (handler) => {
        cleanup = handler;
    });
    let stopped;
    let timer;
    function forceExit() {
        killInFlightCommands();
        process.exit(130);
    }
    function interrupt() {
        if (controller.signal.aborted)
            forceExit();
        controller.abort();
        if (cleanup) {
            timer = setTimeout(forceExit, SHUTDOWN_MS);
            stopped = cleanup(ports.now().getTime() + SHUTDOWN_MS).catch((error) => {
                ports.log(formatError(error));
            });
            return;
        }
        stopped = waitForInFlightCommands(killInFlightCommands(), EARLY_SHUTDOWN_MS).then(forceExit);
    }
    for (const signal of signals)
        process.on(signal, interrupt);
    let release;
    try {
        if (options?.lock)
            release = await acquireLock(options.lock, ports.signal, ports.log, ports.now);
        ports.signal.throwIfAborted();
        process.exitCode = (await action(ports)) ?? 0;
    }
    catch (error) {
        if (!controller.signal.aborted)
            console.error(options?.error?.(error) ?? formatError(error));
        process.exitCode = error instanceof UsageError ? 2 : 1;
    }
    finally {
        try {
            await stopped;
            await release?.();
        }
        finally {
            clearTimeout(timer);
            if (controller.signal.aborted)
                process.exitCode = 130;
            for (const signal of signals)
                process.off(signal, interrupt);
        }
    }
}
function formatError(error) {
    const message = errorMessage(error);
    return message.startsWith("error: ") ? message : `error: ${message}`;
}
