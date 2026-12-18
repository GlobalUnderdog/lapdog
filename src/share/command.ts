import { ORPCError } from "@orpc/client";
import type { Command } from "commander";
import { type CloudClient, createCloudClient } from "../cloud/client.js";
import { CloudStore } from "../cloud/cloud-store.js";
import { RepoSchema, ShaSchema } from "../cloud/contract.js";
import { SHA256_SKIP_WARNING } from "../cloud/upload-run.js";
import { UsageError } from "../core/command.js";
import { renderShareMarkdown, type ShareBadgeRecord } from "../core/comment.js";
import type { CheckRecord } from "../core/store.js";
import { resolveApiUrl, resolveToken } from "../lib/auth-store.js";
import { currentBranch, resolveCommit } from "../lib/clis/git.js";
import { repoSlug } from "../lib/git.js";
import { invoke } from "../lib/invoke.js";
import { createLocalStore } from "../lib/local-store.js";
import type { CommandPorts } from "../lib/ports.js";
import { formatUploadSummary, selectRunsToUpload } from "./select-runs.js";

type Link = Awaited<ReturnType<CloudClient["shares"]["list"]>>[number];
const audience = (link: Pick<Link, "repo" | "access">) =>
	link.access === "link"
		? "anyone with the link"
		: `only people who can read ${link.repo} on GitHub, after signing in`;

export function formatShareLines({
	short,
	url,
	claimUrl,
	expiresAt,
	repo,
	access,
	reused,
	now = Date.now(),
}: {
	short: string;
	url: string;
	claimUrl?: string;
	expiresAt: string | null;
	repo: string;
	access: "link" | "github-read";
	reused: boolean;
	now?: number;
}): string[] {
	const lines = [
		`shared the latest results for ${short}${reused ? " (existing link)" : ""}: ${url}`,
	];
	const hint = reused ? "; --force creates a new link" : "";
	if (expiresAt) {
		const days = Math.max(
			0,
			Math.round((Date.parse(expiresAt) - now) / 86400000),
		);
		const duration = claimUrl
			? "72 hours"
			: `${days} day${days === 1 ? "" : "s"}${reused ? " left" : ""}`;
		lines.push(
			`${audience({ repo, access })} can open it until ${expiresAt.slice(0, 16).replace("T", " ")} UTC (${duration})${hint}`,
		);
	} else {
		lines.push(
			`${audience({ repo, access })} can open it (never expires)${hint}`,
		);
	}
	if (claimUrl) {
		lines.push(`to keep it 30 days, open ${claimUrl} and sign in`);
	}
	return lines;
}

function buildBadgeRecords({
	present,
	checks,
	uploadedRunId,
	screens,
	uploadedScreensId,
}: {
	present: {
		checks: ReadonlyArray<{
			name: string;
			runId: string;
			outcome: CheckRecord["outcome"];
		}>;
		screens: { id: string; changedCount: number } | null;
	};
	checks: readonly CheckRecord[];
	uploadedRunId?: string;
	screens?: { results: ReadonlyArray<unknown> };
	uploadedScreensId?: string;
}): ShareBadgeRecord[] {
	const checkRecords = new Map<string, ShareBadgeRecord>();
	for (const c of present.checks) {
		checkRecords.set(c.name, {
			kind: "check",
			name: c.name,
			runId: c.runId,
			outcome: c.outcome,
		});
	}
	if (uploadedRunId) {
		for (const c of checks) {
			checkRecords.set(c.name, {
				kind: "check",
				name: c.name,
				runId: uploadedRunId,
				outcome: c.outcome,
			});
		}
	}
	const records: ShareBadgeRecord[] = [...checkRecords.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([, rec]) => rec);
	if (present.screens) {
		records.push({
			kind: "screens",
			id: present.screens.id,
			changedCount: present.screens.changedCount,
		});
	} else if (uploadedScreensId && screens) {
		records.push({
			kind: "screens",
			id: uploadedScreensId,
			changedCount: screens.results.length,
		});
	}
	return records;
}
class Refused extends Error {}
class LocalError extends UsageError {}
function shareError(error: unknown) {
	return error instanceof ORPCError && error.status === 401
		? "lapdog login expired; run lapdog auth login"
		: error instanceof Refused || error instanceof LocalError
			? error.message
			: "could not share results";
}
async function manage(ports: CommandPorts, value?: string) {
	const apiUrl = ports.auth.resolveApiUrl();
	const auth = await ports.auth.resolveToken(apiUrl);
	if (!auth) throw new Refused("sign in with lapdog auth login first");
	const { shares } = createCloudClient({ apiUrl, token: auth.token });
	const links = await shares.list();
	if (value === undefined) {
		for (const l of links) {
			const expiry = l.expiresAt
				? `expires ${l.expiresAt.slice(0, 10)}`
				: "never expires";
			ports.print(
				`${l.url}  ${l.commit.slice(0, 7)}  ${l.repo}  ${expiry}  ${audience(l)}`,
			);
		}
		return;
	}
	const exactToken = value.match(/^https?:\/\/[^/]+\/r\/([\w-]{22})$/)?.[1];
	const prefix = value.replace(/…$/, "");
	const matches = links.filter((l) => {
		const token = l.url.match(/\/r\/([\w-]{22})$/)?.[1];
		if (!token) return false;
		if (exactToken) return token === exactToken;
		return prefix.length > 0 && token.startsWith(prefix);
	});
	if (matches.length !== 1)
		throw new Refused("unknown or ambiguous share link");
	await shares.revoke({ id: matches[0].id });
	ports.print(`revoked ${matches[0].url}`);
}

export async function publish({
	commit: ref,
	force,
	json,
	markdown,
}: {
	commit: string;
	force?: boolean;
	json?: boolean;
	markdown?: boolean;
}) {
	const cwd = process.cwd();
	const commit = ShaSchema.parse(
		await resolveCommit(cwd, ref).catch(() => {
			throw new LocalError(`could not resolve commit ${ref}`);
		}),
	);
	const repo = await repoSlug()
		.then((slug) => RepoSchema.parse(slug))
		.catch(() => {
			throw new LocalError("expected a GitHub origin");
		});
	const branch = await currentBranch(cwd);
	const localStore = await createLocalStore(cwd).catch(() => {
		throw new LocalError("could not read local results");
	});
	const local = await localStore.readCommit(commit).catch(() => {
		throw new LocalError("could not read local results");
	});
	const apiUrl = resolveApiUrl();
	const auth = await resolveToken(apiUrl);
	const { shares } = createCloudClient({ apiUrl, token: auth?.token });
	const short = commit.slice(0, 7);
	const empty = new Refused(
		`nothing recorded for ${short}; run lapdog checks first`,
	);
	const hasLocal =
		local.checks.length > 0 || local.runs.length > 0 || !!local.screens;
	if (!(auth || hasLocal)) throw empty;
	const link = auth
		? await shares.create({ repo, commit, ...(force ? { force: true } : {}) })
		: await shares.createTemporary({ repo, commit });
	const reused = "reused" in link ? link.reused : false;
	const present =
		"present" in link ? link.present : { checks: [], runs: [], screens: null };
	const presentCheckNames = new Set(present.checks.map((c) => c.name));
	const checks = local.checks.filter((c) => !presentCheckNames.has(c.name));
	const { selected: runs, skippedSha256 } = selectRunsToUpload(
		local.runs,
		present.runs,
	);
	if (skippedSha256.length > 0) {
		console.error(SHA256_SKIP_WARNING);
	}
	const screens = present.screens ? undefined : local.screens;
	const uploaded = {
		checks: checks.map((c) => c.name),
		runs: runs.map((r) => r.record.name),
		screens: !!screens,
	};
	const deps = {
		apiUrl,
		strict: true,
		resolveToken: async () =>
			"uploadKey" in link
				? { token: link.uploadKey, source: "env" as const }
				: auth,
		stdout: () => undefined,
		stderr: () => {
			throw new Refused("could not upload results");
		},
	};
	const cloudStore = new CloudStore({ deps });
	let uploadedRunId: string | undefined;
	let uploadedScreensId: string | undefined;
	try {
		if (
			!(hasLocal || present.screens) &&
			present.checks.length === 0 &&
			present.runs.length === 0
		)
			throw empty;
		if (!json && (checks.length > 0 || runs.length > 0 || screens))
			console.error(
				formatUploadSummary({
					checks: checks.length,
					screens: !!screens,
					runs: runs.length,
					short,
				}),
			);
		if (checks.length > 0) {
			const localPaths = new Map<string, string>();
			const logs = await Promise.all(
				checks.map(async ({ name }) => {
					const { path, log } = await localStore.checkLog(commit, name);
					if (path) localPaths.set(name, path);
					return { name, log };
				}),
			);
			const res = await cloudStore.writeChecks({
				localPaths,
				repo,
				branch,
				sha: commit,
				checks,
				logs,
			});
			uploadedRunId = res.id;
		}
		for (const r of runs) {
			const { path, log } = await localStore.runLog(commit, r.id);
			await cloudStore.writeRun({
				repo,
				branch,
				localId: r.id,
				localPath: path,
				record: r.record,
				files:
					log === undefined
						? []
						: [
								{
									name: "output.log",
									bytes: Buffer.from(log, "utf8"),
									mediaType: "text/plain",
								},
							],
			});
		}
		if (screens?.outDir) {
			const res = await cloudStore.writeScreens({
				...screens,
				outDir: screens.outDir,
				repo,
				branch,
			});
			uploadedScreensId = res.id;
		}
	} catch (error) {
		if (auth && !reused)
			await shares.revoke({ id: link.id }).catch(() => undefined);
		throw error;
	}
	const { url, access, expiresAt } = link;
	const claimUrl = "claimUrl" in link ? link.claimUrl : undefined;
	if (json) {
		console.log(
			JSON.stringify({
				url,
				claimUrl,
				expiresAt,
				access,
				repo,
				commit,
				reused,
				uploaded,
			}),
		);
		return;
	}
	const statusOut = markdown ? console.error : console.log;
	for (const line of formatShareLines({
		short,
		url,
		claimUrl,
		expiresAt,
		repo,
		access,
		reused,
	})) {
		statusOut(line);
	}
	if (markdown) {
		console.log(
			renderShareMarkdown({
				shareUrl: url,
				repo,
				commit,
				records: buildBadgeRecords({
					present,
					checks,
					uploadedRunId,
					screens,
					uploadedScreensId,
				}),
				notRun: local.notRun.length > 0 ? local.notRun : undefined,
			}),
		);
	}
}
export function configureShare(command: Command) {
	command
		.description("Share the latest results for a commit")
		.option("--commit <ref>", "commit to share", "HEAD")
		.option("--force", "create a new link even if one already exists")
		.option("--json", "print the link as JSON")
		.option("--markdown", "print Badge markdown for a pull request comment")
		.action(async (options) => {
			if (!options.commit || options.commit.startsWith("-"))
				command.error("invalid commit", { exitCode: 2 });
			if (options.json && options.markdown)
				command.error("use --json or --markdown, not both", { exitCode: 2 });
			await invoke(() => publish(options), { error: shareError });
		});
	command
		.command("list")
		.description("List your links")
		.action(() => invoke((ports) => manage(ports), { error: shareError }));
	command
		.command("revoke <link>")
		.description("Revoke a URL or prefix")
		.action((value) =>
			invoke((ports) => manage(ports, value), { error: shareError }),
		);
}
