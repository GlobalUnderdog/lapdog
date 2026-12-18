import { mkdtempSync, rmSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_LOG_BYTES } from "../core/records.js";
import { spawnTracked } from "./clis/process.js";
import { collect } from "./collect.js";
export function temporary(prefix) {
    const path = mkdtempSync(join(tmpdir(), prefix));
    return { path, remove: () => rmSync(path, { force: true, recursive: true }) };
}
export async function execute(signal, argv, cwd, root, timeout) {
    signal.throwIfAborted();
    const dir = temporary("lapdog-attach-");
    try {
        const result = await spawnTracked({
            argv,
            cwd,
            root,
            attachDir: dir.path,
            env: process.env,
            input: "inherit",
            signal,
            timeout,
            // Keep one extra byte so collect can reject an oversized log.
            captureLimit: MAX_LOG_BYTES + 1,
            output: process,
        }).result;
        signal.throwIfAborted();
        if (result.error)
            throw result.error;
        const code = result.code ??
            (result.signal ? 128 + constants.signals[result.signal] : 1);
        return {
            exitCode: result.timedOut ? null : code,
            files: collect(dir.path, [
                { name: "output.log", bytes: result.output, mediaType: "text/plain" },
            ]),
        };
    }
    finally {
        dir.remove();
    }
}
export async function runShellCheck(shell, cwd, root, timeout, signal) {
    const result = await spawnTracked({
        shell,
        cwd,
        root,
        timeout,
        signal,
        captureLimit: MAX_LOG_BYTES + 1,
    }).result;
    const truncated = result.output.length > MAX_LOG_BYTES;
    const log = truncated
        ? result.output.subarray(0, MAX_LOG_BYTES - 64).toString() +
            "\nlapdog: check log truncated\n"
        : result.output.toString();
    return {
        code: result.code ?? 1,
        timedOut: result.timedOut,
        log: result.error ? `lapdog: ${result.error.message}\n` : log,
    };
}
