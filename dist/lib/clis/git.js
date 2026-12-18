import { command, spawnTracked } from "./process.js";
async function git(args, cwd = process.cwd()) {
    return (await command(["git", ...args], cwd)).stdout.trimEnd();
}
export function resolveGitDir(cwd) {
    return git(["rev-parse", "--path-format=absolute", "--git-dir"], cwd);
}
export function workingTreeStatus(cwd = process.cwd()) {
    return git(["status", "--porcelain"], cwd);
}
export function currentBranch(cwd) {
    return git(["branch", "--show-current"], cwd);
}
export async function remoteDefaultBranch(cwd, offline) {
    try {
        const ref = await git(["symbolic-ref", "refs/remotes/origin/HEAD"], cwd);
        return ref.replace(/^refs\/remotes\/origin\//, "");
    }
    catch (error) {
        if (offline)
            throw error;
        const refs = await git(["ls-remote", "--symref", "origin", "HEAD"], cwd);
        const branch = /^ref: refs\/heads\/([^\t]+)\tHEAD/m.exec(refs)?.[1];
        if (!branch)
            throw error;
        return branch;
    }
}
export function headCommit(cwd) {
    return git(["rev-parse", "HEAD"], cwd);
}
export function mergeBaseWithOrigin(branch, cwd) {
    return git(["merge-base", `origin/${branch}`, "HEAD"], cwd);
}
export async function diffNames(base, cwd) {
    return (await git(["diff", "--name-only", base, "HEAD"], cwd))
        .split("\n")
        .filter(Boolean);
}
export function originConfigUrl(cwd) {
    return git(["config", "--get", "remote.origin.url"], cwd);
}
export function remoteBranchRef(branch) {
    return git(["ls-remote", "origin", `refs/heads/${branch}`]);
}
export function upstreamBranch() {
    return git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
}
export async function pushBranch(branch, hasUpstream) {
    await git(hasUpstream ? ["push"] : ["push", "-u", "origin", branch]);
}
export function repositoryRoot(cwd) {
    return git(["rev-parse", "--show-toplevel"], cwd);
}
export function fetchOriginBranch(repo, branch) {
    return git(["fetch", "--quiet", "origin", branch], repo);
}
export function resolveCommit(repo, ref) {
    return git(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], repo);
}
export function mergeBase(repo, base, head) {
    return git(["merge-base", base, head], repo);
}
export function commonDir(repo) {
    return git(["rev-parse", "--git-common-dir"], repo);
}
export async function diffPaths(repo, base, head) {
    return (await git(["diff", "--name-only", "--no-renames", "-z", base, head], repo))
        .split("\0")
        .filter(Boolean);
}
export async function hasTrackedPath(repo, sha, path) {
    return Boolean(await git(["--literal-pathspecs", "ls-tree", sha, "--", path], repo));
}
export function checkoutDetached(repo, sha) {
    return git(["checkout", "--quiet", "--detach", "--force", sha], repo);
}
export function addDetachedWorktree(repo, dir, sha) {
    return git(["worktree", "add", "--quiet", "--detach", dir, sha], repo);
}
// Extracts `path` as committed at `sha` into `dir`: `git archive` of that
// tree piped into `tar`, so the copy holds only committed files, never
// untracked or ignored ones, and nothing from outside `path`.
export async function extractTree(root, sha, path, dir, signal) {
    const tree = path === "." ? sha : `${sha}:${path}`;
    let archiveError = "";
    let tarError = "";
    const archive = spawnTracked({
        argv: ["git", "archive", "--format=tar", tree],
        cwd: root,
        signal,
        onData: (stream, data) => {
            if (stream === "stderr")
                archiveError += data.toString();
        },
    });
    const tar = spawnTracked({
        argv: ["tar", "-x", "-C", dir],
        input: "pipe",
        signal,
        onData: (stream, data) => {
            if (stream === "stderr")
                tarError += data.toString();
        },
    });
    if (tar.child.stdin) {
        tar.child.stdin.on("error", () => archive.kill());
        archive.child.stdout?.pipe(tar.child.stdin);
    }
    const [archived, extracted] = await Promise.all([archive.result, tar.result]);
    signal?.throwIfAborted();
    if (archived.code !== 0)
        throw new Error(`copy: ${path} is not a folder at ${sha.slice(0, 7)}; fix copy in lapdog.yml (${archiveError.trim() || archived.error?.message || `git archive exited ${archived.code}`})`);
    if (extracted.code !== 0)
        throw new Error(`copy: extracting ${path} failed (${tarError.trim() || extracted.error?.message || `tar exited ${extracted.code}`})`);
}
export function removeWorktree(repo, dir) {
    return git(["worktree", "remove", "--force", dir], repo);
}
export async function isIgnored(path, cwd) {
    try {
        await git(["check-ignore", "-q", path], cwd);
        return true;
    }
    catch {
        return false;
    }
}
