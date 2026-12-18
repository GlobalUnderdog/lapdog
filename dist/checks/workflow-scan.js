import { basename } from "node:path";
import YAML, { isMap } from "yaml";
export const ACT_DEFAULT_IMAGE = "catthehacker/ubuntu:act-latest";
export const DEFAULT_JOB_TIMEOUT_MINUTES = 30;
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function detectEvent(onField) {
    if (typeof onField === "string") {
        return onField === "pull_request" ? "pull_request" : "push";
    }
    if (Array.isArray(onField)) {
        return onField.includes("pull_request") ? "pull_request" : "push";
    }
    if (isRecord(onField)) {
        return Object.hasOwn(onField, "pull_request") ? "pull_request" : "push";
    }
    return "push";
}
function normalizeNeeds(needs) {
    if (typeof needs === "string")
        return [needs];
    if (Array.isArray(needs)) {
        return needs.filter((item) => typeof item === "string");
    }
    return [];
}
function extractRawRunsOn(runsOn) {
    if (typeof runsOn === "string")
        return [runsOn];
    if (Array.isArray(runsOn)) {
        return runsOn.filter((item) => typeof item === "string");
    }
    if (isRecord(runsOn) && runsOn.labels !== undefined) {
        return extractRawRunsOn(runsOn.labels);
    }
    return [];
}
function resolveMatrixValues(job, key) {
    const strategy = job.strategy;
    if (!(isRecord(strategy) && isRecord(strategy.matrix)))
        return [];
    const matrix = strategy.matrix;
    const values = [];
    const axis = matrix[key];
    if (Array.isArray(axis)) {
        for (const item of axis) {
            if (typeof item === "string")
                values.push(item);
        }
    }
    const include = matrix.include;
    if (Array.isArray(include)) {
        for (const entry of include) {
            if (isRecord(entry) && typeof entry[key] === "string") {
                values.push(entry[key]);
            }
        }
    }
    return values;
}
function resolveRunsOnLabels(job) {
    const raw = extractRawRunsOn(job["runs-on"]);
    const resolved = [];
    for (const entry of raw) {
        const matrixMatch = /^\$\{\{\s*matrix\.([A-Za-z0-9_-]+)\s*\}\}$/.exec(entry.trim());
        if (matrixMatch) {
            const values = resolveMatrixValues(job, matrixMatch[1]);
            if (values.length > 0) {
                resolved.push(...values);
                continue;
            }
        }
        resolved.push(entry);
    }
    return resolved;
}
function unsupportedRunnerLabel(labels) {
    for (const label of labels) {
        if (/^(?:macos|windows)(?:-|$)/i.test(label.trim())) {
            return label.trim();
        }
    }
    return undefined;
}
const SECRET_DOT_PATTERN = /\bsecrets\.([A-Za-z_][A-Za-z0-9_]*)\b/g;
const SECRET_BRACKET_PATTERN = /\bsecrets\[\s*['"]([^'"]+)['"]\s*\]/g;
function findSecretInString(text) {
    for (const pattern of [SECRET_DOT_PATTERN, SECRET_BRACKET_PATTERN]) {
        pattern.lastIndex = 0;
        for (const match of text.matchAll(pattern)) {
            const name = match[1];
            if (name && name.toUpperCase() !== "GITHUB_TOKEN") {
                return name;
            }
        }
    }
    return undefined;
}
function findSecretInValue(value) {
    if (typeof value === "string")
        return findSecretInString(value);
    if (Array.isArray(value)) {
        for (const item of value) {
            const found = findSecretInValue(item);
            if (found)
                return found;
        }
        return undefined;
    }
    if (isRecord(value)) {
        for (const item of Object.values(value)) {
            const found = findSecretInValue(item);
            if (found)
                return found;
        }
    }
    return undefined;
}
function findJobSecret(job) {
    const fields = ["steps", "env", "with", "services", "if", "container"];
    for (const field of fields) {
        if (job[field] === undefined)
            continue;
        const found = findSecretInValue(job[field]);
        if (found)
            return found;
    }
    return undefined;
}
const FORK_EXCLUSION_PATTERNS = [
    /!\s*github\.event\.pull_request\.head\.repo\.fork\b/,
    /\bgithub\.event\.pull_request\.head\.repo\.fork\s*==\s*false\b/,
    /\bfalse\s*==\s*github\.event\.pull_request\.head\.repo\.fork\b/,
    /\bgithub\.event\.pull_request\.head\.repo\.full_name\s*==\s*github\.repository\b/,
    /\bgithub\.repository\s*==\s*github\.event\.pull_request\.head\.repo\.full_name\b/,
    /\bgithub\.event\.pull_request\.head\.repo\.full_name\s*==\s*github\.event\.pull_request\.base\.repo\.full_name\b/,
    /\bgithub\.event\.pull_request\.head\.repo\.id\s*==\s*github\.event\.pull_request\.base\.repo\.id\b/,
];
function excludesForks(ifExpr) {
    if (typeof ifExpr !== "string")
        return false;
    return FORK_EXCLUSION_PATTERNS.some((pattern) => pattern.test(ifExpr));
}
function directNotRunReason(job) {
    const labels = resolveRunsOnLabels(job);
    const unsupported = unsupportedRunnerLabel(labels);
    if (unsupported)
        return `runs-on ${unsupported}`;
    const secret = findJobSecret(job);
    if (secret)
        return `needs secret ${secret}`;
    if (excludesForks(job.if))
        return "excludes forks";
    return undefined;
}
function valuesEqual(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
}
function matchesSubset(leg, subset) {
    return Object.entries(subset).every(([key, value]) => Object.hasOwn(leg, key) && valuesEqual(leg[key], value));
}
export function countMatrixLegs(job) {
    const strategy = job.strategy;
    if (!(isRecord(strategy) && isRecord(strategy.matrix)))
        return 1;
    const matrix = strategy.matrix;
    const axisKeys = Object.keys(matrix).filter((key) => key !== "include" && key !== "exclude" && Array.isArray(matrix[key]));
    let legs = axisKeys.length > 0 ? [{}] : [];
    for (const key of axisKeys) {
        const values = matrix[key];
        const next = [];
        for (const leg of legs) {
            for (const value of values) {
                next.push({ ...leg, [key]: value });
            }
        }
        legs = next;
    }
    if (Array.isArray(matrix.exclude)) {
        const excludes = matrix.exclude.filter(isRecord);
        legs = legs.filter((leg) => !excludes.some((entry) => matchesSubset(leg, entry)));
    }
    if (Array.isArray(matrix.include)) {
        for (const entry of matrix.include) {
            if (!isRecord(entry))
                continue;
            const matchingKeys = axisKeys.filter((key) => Object.hasOwn(entry, key));
            const matchedExisting = matchingKeys.length > 0 &&
                legs.some((leg) => matchingKeys.every((key) => valuesEqual(leg[key], entry[key])));
            if (!matchedExisting) {
                legs.push({ ...entry });
            }
        }
    }
    return Math.max(1, legs.length);
}
function jobTimeoutSeconds(job) {
    const minutes = job["timeout-minutes"];
    if (typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0) {
        return Math.round(minutes * 60);
    }
    return DEFAULT_JOB_TIMEOUT_MINUTES * 60;
}
function collectJobImagesAndPlatforms(job, images, platforms) {
    const labels = resolveRunsOnLabels(job);
    let sawUbuntu = false;
    for (const label of labels) {
        const trimmed = label.trim();
        if (/^ubuntu-/i.test(trimmed)) {
            sawUbuntu = true;
            platforms.set(trimmed, ACT_DEFAULT_IMAGE);
        }
    }
    if (sawUbuntu || labels.length === 0) {
        if (!sawUbuntu)
            platforms.set("ubuntu-latest", ACT_DEFAULT_IMAGE);
        images.add(ACT_DEFAULT_IMAGE);
    }
    if (isRecord(job.services)) {
        for (const svc of Object.values(job.services)) {
            if (isRecord(svc) &&
                typeof svc.image === "string" &&
                !svc.image.includes("${{")) {
                images.add(svc.image);
            }
        }
    }
    if (typeof job.container === "string" && !job.container.includes("${{")) {
        images.add(job.container);
    }
    else if (isRecord(job.container) &&
        typeof job.container.image === "string" &&
        !job.container.image.includes("${{")) {
        images.add(job.container.image);
    }
}
export function scanWorkflow(workflowPath, yamlText) {
    let doc;
    try {
        doc = YAML.parse(yamlText);
    }
    catch {
        throw new Error(`error: ${workflowPath}: invalid YAML`);
    }
    if (!isRecord(doc)) {
        throw new Error(`error: ${workflowPath}: invalid YAML`);
    }
    if (!isRecord(doc.jobs) || Object.keys(doc.jobs).length === 0) {
        throw new Error(`error: ${workflowPath}: workflow has no jobs`);
    }
    const workflowFile = basename(workflowPath);
    const event = detectEvent(doc.on);
    const entries = Object.entries(doc.jobs);
    const jobsById = new Map();
    for (const [jobId, rawJob] of entries) {
        if (!isRecord(rawJob)) {
            throw new Error(`error: ${workflowPath}: job "${jobId}" must be a map`);
        }
        jobsById.set(jobId, rawJob);
    }
    const notRunReasonById = new Map();
    for (const [jobId, job] of jobsById) {
        const reason = directNotRunReason(job);
        if (reason)
            notRunReasonById.set(jobId, reason);
    }
    let changed = true;
    while (changed) {
        changed = false;
        for (const [jobId, job] of jobsById) {
            if (notRunReasonById.has(jobId))
                continue;
            const missingDep = normalizeNeeds(job.needs).find((dep) => notRunReasonById.has(dep));
            if (missingDep) {
                notRunReasonById.set(jobId, `needs ${missingDep}, which is not run`);
                changed = true;
            }
        }
    }
    const checks = [];
    const notRun = [];
    const jobIds = new Map();
    const matrixLegs = new Map();
    const images = new Set();
    const platforms = new Map();
    for (const [jobId, job] of jobsById) {
        const checkName = `${workflowFile}/${jobId}`;
        const reason = notRunReasonById.get(jobId);
        if (reason) {
            notRun.push({ job: checkName, jobId, reason });
            continue;
        }
        const depends_on = normalizeNeeds(job.needs)
            .filter((dep) => jobsById.has(dep))
            .map((dep) => `${workflowFile}/${dep}`);
        checks.push({
            name: checkName,
            timeout: jobTimeoutSeconds(job),
            depends_on,
        });
        jobIds.set(checkName, jobId);
        matrixLegs.set(checkName, countMatrixLegs(job));
        collectJobImagesAndPlatforms(job, images, platforms);
    }
    return {
        workflowFile,
        event,
        checks,
        notRun,
        jobIds,
        matrixLegs,
        images: [...images],
        platforms: [...platforms.entries()].map(([label, image]) => ({
            label,
            image,
        })),
    };
}
export function trimWorkflow(yamlText, keepJobIds) {
    const doc = YAML.parseDocument(yamlText);
    const jobsNode = doc.get("jobs", true);
    if (!isMap(jobsNode))
        return doc.toString();
    for (const item of [...jobsNode.items]) {
        const key = String(item.key);
        if (!keepJobIds.has(key)) {
            jobsNode.delete(key);
            continue;
        }
        if (isMap(item.value) && !item.value.has("timeout-minutes")) {
            item.value.set("timeout-minutes", DEFAULT_JOB_TIMEOUT_MINUTES);
        }
    }
    return doc.toString();
}
