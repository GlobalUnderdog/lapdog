import { checkCommit } from "./clis/gh.js";
import * as git from "./clis/git.js";
const slugPattern = /^([a-z\d_.-]+)\/([a-z\d_.-]+)$/i;
export function parseRepoSlug(slug) {
    const match = slugPattern.exec(slug);
    if (!match)
        throw new Error("invalid GitHub repository slug");
    return { owner: match[1], name: match[2] };
}
export function parseGitHubRemote(url) {
    const match = /^(?:(?:https?|ssh):\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:)([^/]+\/[^/]+)\/?$/i.exec(url);
    if (!match)
        throw new Error("origin is not a GitHub remote");
    return parseRepoSlug(match[1].replace(/\.git$/i, ""));
}
export function repoSlug(repo) {
    return `${repo.owner}/${repo.name}`;
}
export async function readGitHubRepo(cwd) {
    const url = await git.originConfigUrl(cwd).catch(() => undefined);
    if (!url)
        throw new Error("no origin remote configured");
    return parseGitHubRemote(url);
}
export async function readRepoContext(cwd, options) {
    const root = await git.repositoryRoot(cwd);
    const [repo, branch, head, defaultBranch] = await Promise.all([
        options?.github ? readGitHubRepo(root) : undefined,
        git.currentBranch(root),
        git.headCommit(root),
        options?.defaultBranch
            ? git.remoteDefaultBranch(root, options.offline).catch(() => "main")
            : undefined,
    ]);
    return { root, repo, branch, defaultBranch, head };
}
export async function requirePushed(repo, sha) {
    await checkCommit(repoSlug(repo), sha);
}
