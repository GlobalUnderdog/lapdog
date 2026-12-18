import process from "node:process";
import { type Command, InvalidArgumentError, Option } from "commander";
import { UsageError } from "../core/command.js";
import {
	errorMessage,
	killInFlightCommands,
	waitForInFlightCommands,
} from "./clis/process.js";
import { acquireLock } from "./lock.js";
import { type CommandPorts, realPorts } from "./ports.js";

export type LockOptions = { lock?: string; noLock?: boolean };

export function lockOptions(
	command: Command,
	{ lock, noLock }: { lock?: string; noLock?: false },
): LockOptions {
	if (lock !== undefined && noLock === false)
		command.error("error: use --no-lock or --lock, not both", { exitCode: 2 });
	return { lock, noLock: noLock === false };
}

export function configureLock(command: Command) {
	return command
		.option("--lock <path>", "set the lock file path", (value) => {
			if (!value) throw new InvalidArgumentError("expected a lock file path");
			return value;
		})
		.addOption(
			// Keep both flags so the fallback path can distinguish no flag from --no-lock.
			Object.assign(new Option("--no-lock", "run without waiting for a lock"), {
				attributeName: () => "noLock",
			}),
		);
}

export type Interrupt = (deadline: number) => Promise<void>;

const SHUTDOWN_MS = 10_000;
const EARLY_SHUTDOWN_MS = 3_000;
const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

export async function invoke(
	action: (ports: CommandPorts) => Promise<number | undefined> | Promise<void>,
	options?: {
		lock?: LockOptions;
		graceful?: boolean;
		error?: (error: unknown) => string;
	},
) {
	const controller = new AbortController();
	let cleanup: Interrupt | undefined = options?.graceful
		? () => Promise.resolve()
		: undefined;
	const ports = realPorts(controller.signal, (handler) => {
		cleanup = handler;
	});
	let stopped: Promise<void> | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	function forceExit() {
		killInFlightCommands();
		process.exit(130);
	}
	function interrupt() {
		if (controller.signal.aborted) forceExit();
		controller.abort();
		if (cleanup) {
			timer = setTimeout(forceExit, SHUTDOWN_MS);
			stopped = cleanup(ports.now().getTime() + SHUTDOWN_MS).catch((error) => {
				ports.log(formatError(error));
			});
			return;
		}
		stopped = waitForInFlightCommands(
			killInFlightCommands(),
			EARLY_SHUTDOWN_MS,
		).then(forceExit);
	}

	for (const signal of signals) process.on(signal, interrupt);
	let release: Awaited<ReturnType<typeof acquireLock>>;
	try {
		if (options?.lock)
			release = await acquireLock(
				options.lock,
				ports.signal,
				ports.log,
				ports.now,
			);
		ports.signal.throwIfAborted();
		process.exitCode = (await action(ports)) ?? 0;
	} catch (error) {
		if (!controller.signal.aborted)
			console.error(options?.error?.(error) ?? formatError(error));
		process.exitCode = error instanceof UsageError ? 2 : 1;
	} finally {
		try {
			await stopped;
			await release?.();
		} finally {
			clearTimeout(timer);
			if (controller.signal.aborted) process.exitCode = 130;
			for (const signal of signals) process.off(signal, interrupt);
		}
	}
}

function formatError(error: unknown) {
	const message = errorMessage(error);
	return message.startsWith("error: ") ? message : `error: ${message}`;
}
