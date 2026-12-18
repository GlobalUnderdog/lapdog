import { ORPCError } from "@orpc/client";
import type { Command } from "commander";
import { UsageError } from "../core/command.js";
import {
	type CheckRecord,
	countScreenStatuses,
	RepoSchema,
	type ScreenCounts,
	type ScreenStatus,
	ShaSchema,
} from "../core/records.js";
import { CloudStoreError } from "../core/store.js";
import type { SyncResult } from "../lib/cli-store.js";
import { invoke } from "../lib/invoke.js";
import type { CommandPorts } from "../lib/ports.js";
import { repoSlug } from "../lib/repo-context.js";
import { renderShareMarkdown, type ShareBadgeRecord } from "./markdown.js";
import { formatUploadSummary } from "./select-runs.js";

type CloudClient = ReturnType<CommandPorts["createCloudClient"]>;
type Link = Awaited<ReturnType<CloudClient["shares"]["list"]>>[number];
type CreatedShare =
	| Awaited<ReturnType<CloudClient["shares"]["create"]>>
	| Awaited<ReturnType<CloudClient["shares"]["createTemporary"]>>;
type SharePresent = {
	checks: ReadonlyArray<{
		name: string;
		runId: string;
		outcome: CheckRecord["outcome"];
	}>;
	runs: ReadonlyArray<{ name: string; localId: string }>;
	screens: ({ id: string } & ScreenCounts) | null;
};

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
	present: SharePresent;
	checks: readonly CheckRecord[];
	uploadedRunId?: string;
	screens?: { results: ReadonlyArray<{ status: ScreenStatus }> };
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
			...present.screens,
		});
	} else if (uploadedScreensId && screens) {
		records.push({
			kind: "screens",
			id: uploadedScreensId,
			...countScreenStatuses(screens.results),
		});
	}
	return records;
}

class Refused extends Error {}
class LocalError extends UsageError {}

function shareError(error: unknown) {
	if (
		(error instanceof ORPCError && error.status === 401) ||
		(error instanceof CloudStoreError && error.code === "unauthenticated")
	) {
		return "lapdog login expired; run lapdog auth login";
	}
	return error instanceof Refused || error instanceof LocalError
		? error.message
		: "could not share results";
}

async function manage(ports: CommandPorts, value?: string) {
	const apiUrl = ports.auth.resolveApiUrl();
	const auth = await ports.auth.resolveToken(apiUrl);
	if (!auth) throw new Refused("sign in with lapdog auth login first");
	const { shares } = ports.createCloudClient({ apiUrl, token: auth.token });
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

async function resolveShareTargets(ref: string, ports: CommandPorts) {
	const commit = ShaSchema.parse(
		await ports.git.resolveCommit(ports.cwd, ref).catch(() => {
			throw new LocalError(`could not resolve commit ${ref}`);
		}),
	);
	const github = await ports.readGitHubRepo().catch(() => {
		throw new LocalError("expected a GitHub origin");
	});
	const repo = RepoSchema.parse(repoSlug(github));
	const { root, branch } = await ports.repoContext().catch(() => {
		throw new LocalError("could not read local results");
	});
	const store = await ports
		.createCLIStore({ cwd: ports.cwd, context: { root, branch, repo: github } })
		.catch(() => {
			throw new LocalError("could not read local results");
		});
	return { commit, repo, branch, store };
}

function renderShareOutput(
	{
		commit,
		repo,
		link,
		reused,
		present,
		syncResult,
		json,
		markdown,
	}: {
		commit: string;
		repo: string;
		link: CreatedShare;
		reused: boolean;
		present: SharePresent;
		syncResult: SyncResult;
		json?: boolean;
		markdown?: boolean;
	},
	ports: CommandPorts,
) {
	const short = commit.slice(0, 7);
	const { url, access, expiresAt } = link;
	const claimUrl = "claimUrl" in link ? link.claimUrl : undefined;
	const uploaded = {
		checks: syncResult.checks.map((c) => c.name),
		runs: syncResult.runs.map((r) => r.record.name),
		screens: Boolean(syncResult.screens),
	};
	if (json) {
		ports.print(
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
	const statusOut = markdown ? ports.log : ports.print;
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
		ports.print(
			renderShareMarkdown({
				shareUrl: url,
				repo,
				commit,
				records: buildBadgeRecords({
					present,
					checks: syncResult.checks,
					uploadedRunId: syncResult.uploadedRunId,
					screens: syncResult.screens,
					uploadedScreensId: syncResult.uploadedScreensId,
				}),
				notRun:
					syncResult.local.notRun.length > 0
						? syncResult.local.notRun
						: undefined,
			}),
		);
	}
}

export async function publish(
	{
		commit: ref,
		force,
		json,
		markdown,
	}: {
		commit: string;
		force?: boolean;
		json?: boolean;
		markdown?: boolean;
	},
	ports: CommandPorts,
) {
	const { commit, repo, branch, store } = await resolveShareTargets(ref, ports);
	const apiUrl = ports.auth.resolveApiUrl();
	const auth = await ports.auth.resolveToken(apiUrl);
	const { shares } = ports.createCloudClient({ apiUrl, token: auth?.token });
	const short = commit.slice(0, 7);
	const empty = new Refused(
		`nothing recorded for ${short}; run lapdog checks first`,
	);

	let localReadDone = false;
	let link: CreatedShare | undefined;
	let reused = false;
	let present: SharePresent = { checks: [], runs: [], screens: null };
	let syncResult: SyncResult;
	try {
		syncResult = await store.sync(commit, {
			repo,
			branch,
			prepare: async (local) => {
				localReadDone = true;
				const hasLocal =
					local.checks.length > 0 ||
					local.runs.length > 0 ||
					Boolean(local.screens);
				if (!(auth || hasLocal)) throw empty;
				const created = auth
					? await shares.create({
							repo,
							commit,
							...(force ? { force: true } : {}),
						})
					: await shares.createTemporary({ repo, commit });
				link = created;
				reused = "reused" in created ? created.reused : false;
				present = "present" in created ? created.present : present;
				if (
					!(hasLocal || present.screens) &&
					present.checks.length === 0 &&
					present.runs.length === 0
				) {
					throw empty;
				}
				return {
					present,
					apiUrl,
					token: "uploadKey" in created ? created.uploadKey : auth?.token,
				};
			},
			onUploadStart: ({ checks, runs, screens }) => {
				if (!json && (checks > 0 || runs > 0 || screens)) {
					ports.log(formatUploadSummary({ checks, screens, runs, short }));
				}
			},
		});
	} catch (error) {
		if (!localReadDone) {
			throw new LocalError("could not read local results");
		}
		if (link && auth && !reused) {
			await shares.revoke({ id: link.id }).catch(() => undefined);
		}
		throw error;
	}

	if (!link) throw empty;
	renderShareOutput(
		{ commit, repo, link, reused, present, syncResult, json, markdown },
		ports,
	);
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
			await invoke((ports) => publish(options, ports), { error: shareError });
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
