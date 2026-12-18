import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import process from "node:process";
import { extractTree } from "./git.js";
import { command, safeEnv, spawnTracked } from "./process.js";
export const MIN_ACT_VERSION = "0.2.99";
export function buildActArgs(options) {
    const args = [
        options.event,
        "-W",
        options.workflowPath,
        "--json",
        "--container-daemon-socket",
        "-",
    ];
    if (options.jobs !== undefined) {
        args.push("--concurrent-jobs", String(options.jobs));
    }
    for (const { label, image } of options.platforms) {
        args.push("-P", `${label}=${image}`);
    }
    return args;
}
export function parseSemver(text) {
    const match = /(\d+)\.(\d+)\.(\d+)/.exec(text);
    if (!match)
        return undefined;
    return [Number(match[1]), Number(match[2]), Number(match[3])];
}
export function isVersionAtLeast(actual, minimum) {
    const a = parseSemver(actual);
    const b = parseSemver(minimum);
    if (!(a && b))
        return false;
    for (let i = 0; i < 3; i++) {
        if (a[i] > b[i])
            return true;
        if (a[i] < b[i])
            return false;
    }
    return true;
}
export async function checkDocker() {
    try {
        await command(["docker", "info"]);
    }
    catch {
        throw new Error("error: docker is required for --from-workflow; install and start Docker, then run lapdog checks --from-workflow");
    }
}
export async function checkAct(minVersion = MIN_ACT_VERSION) {
    let output;
    try {
        const res = await command(["act", "--version"]);
        output = `${res.stdout}\n${res.stderr}`.trim();
    }
    catch {
        throw new Error(`error: act >= ${minVersion} is required for --from-workflow; install nektos/act (https://nektosact.com), then run lapdog checks --from-workflow`);
    }
    if (!isVersionAtLeast(output, minVersion)) {
        throw new Error(`error: act >= ${minVersion} is required for --from-workflow (found: ${output}); upgrade nektos/act and try again`);
    }
    return output;
}
export async function ensureDockerImages(images, onPull) {
    for (const image of images) {
        let present = false;
        try {
            await command(["docker", "image", "inspect", image]);
            present = true;
        }
        catch {
            present = false;
        }
        if (present)
            continue;
        onPull?.(image);
        try {
            await command(["docker", "pull", image]);
        }
        catch {
            throw new Error(`error: could not pull Docker image ${image}; check your network and Docker daemon`);
        }
    }
}
export async function prepareNeutralCopy(options) {
    const baseDir = process.env.LAPDOG_ACT_TMPDIR ?? "/tmp/lapdog";
    const safeRepo = options.repoName.replace(/[^A-Za-z0-9._-]/g, "_");
    const copyDir = join(baseDir, safeRepo);
    await rm(copyDir, { recursive: true, force: true });
    await mkdir(copyDir, { recursive: true });
    try {
        await extractTree(options.root, options.sha, ".", copyDir, options.signal);
        const targetWorkflow = join(copyDir, options.workflowRelPath);
        await mkdir(dirname(targetWorkflow), { recursive: true });
        await writeFile(targetWorkflow, options.trimmedWorkflowYaml, "utf8");
        return copyDir;
    }
    catch (error) {
        await rm(copyDir, { recursive: true, force: true });
        throw error;
    }
}
export async function removeNeutralCopy(copyDir) {
    await rm(copyDir, { recursive: true, force: true });
}
function createLineSplitter(onLine) {
    let buffer = "";
    return {
        push(chunk) {
            buffer += chunk;
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() ?? "";
            for (const line of lines)
                onLine(line);
        },
        flush() {
            if (buffer.length > 0) {
                onLine(buffer);
                buffer = "";
            }
        },
    };
}
export async function runActProcess(options) {
    const env = safeEnv();
    delete env.GITHUB_TOKEN;
    const splitters = {
        stdout: createLineSplitter(options.onLine),
        stderr: createLineSplitter(options.onLine),
    };
    const result = await spawnTracked({
        argv: ["act", ...options.args],
        cwd: options.cwd,
        env,
        timeout: options.timeoutMs,
        signal: options.signal,
        onData: (stream, data) => splitters[stream].push(data.toString("utf8")),
    }).result;
    splitters.stdout.flush();
    splitters.stderr.flush();
    return {
        code: result.code ?? 1,
        timedOut: result.timedOut,
        aborted: result.aborted,
    };
}
