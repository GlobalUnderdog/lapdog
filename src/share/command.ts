import { ORPCError } from "@orpc/client";
import type { Command } from "commander";
import { type CloudClient, createCloudClient } from "../cloud/client.js";
import { RepoSchema, ShaSchema } from "../cloud/contract.js";
import { uploadRun } from "../cloud/upload.js";
import { uploadScreens } from "../cloud/upload-screens.js";
import { resolveApiUrl, resolveToken } from "../lib/auth-store.js";
import { headBranch, resolveCommit } from "../lib/clis/git.js";
import { repoSlug } from "../lib/git.js";
import { localResults, readLog } from "../lib/share-store.js";

type Link = Awaited<ReturnType<CloudClient["shares"]["list"]>>[number];
const audience = (link: Pick<Link, "repo" | "access">) =>
	link.access === "link"
		? "anyone with the link"
		: `only people who can read ${link.repo} on GitHub, after signing in`;
class Refused extends Error {}
class LocalError extends Error {}
function fail(error: unknown) {
	console.error(
		error instanceof ORPCError && error.status === 401
			? "lapdog login expired; run lapdog auth login"
			: error instanceof Refused || error instanceof LocalError
				? error.message
				: "could not share results",
	);
	process.exitCode = error instanceof LocalError ? 2 : 1;
}
async function manage(value?: string) {
	const apiUrl = resolveApiUrl();
	const auth = await resolveToken(apiUrl);
	if (!auth) throw new Refused("sign in with lapdog auth login first");
	const { shares } = createCloudClient({ apiUrl, token: auth.token });
	const links = await shares.list();
	if (value === undefined) {
		for (const l of links)
			console.log(
				`${l.url}  ${l.commit.slice(0, 7)}  ${l.repo}  expires ${l.expiresAt.slice(0, 10)}  ${audience(l)}`,
			);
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
	console.log(`revoked ${matches[0].url}`);
}

async function publish({
	commit: ref,
	json,
}: {
	commit: string;
	json?: boolean;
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
	const branch = await headBranch(cwd);
	const local = await localResults(commit).catch(() => {
		throw new LocalError("could not read local results");
	});
	const apiUrl = resolveApiUrl();
	const auth = await resolveToken(apiUrl);
	const { shares } = createCloudClient({ apiUrl, token: auth?.token });
	const short = commit.slice(0, 7);
	const empty = new Refused(
		`nothing recorded for ${short}; run lapdog checks first`,
	);
	const hasLocal = local.checks.length > 0 || !!local.screens;
	if (!(auth || hasLocal)) throw empty;
	const link = auth
		? await shares.create({ repo, commit })
		: await shares.createTemporary({ repo, commit });
	const present =
		"present" in link ? link.present : { checks: [], screens: false };
	const checks = local.checks.filter((c) => !present.checks.includes(c.name));
	const screens = present.screens ? undefined : local.screens;
	const uploaded = { checks: checks.map((c) => c.name), screens: !!screens };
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
	try {
		if (!(hasLocal || present.screens) && present.checks.length === 0)
			throw empty;
		if (!json && (checks.length > 0 || screens))
			console.error(
				`uploading ${checks.length} Check logs and ${screens ? 1 : 0} screens comparisons for ${short}`,
			);
		if (checks.length > 0)
			await uploadRun(
				{
					repo,
					branch,
					sha: commit,
					posts: checks.map((c) => c.post),
					logs: await Promise.all(
						checks.map(async (c) => ({
							check: { name: c.name },
							log: await readLog(c.path),
						})),
					),
				},
				deps,
			);
		if (screens) await uploadScreens({ ...screens, repo, branch }, deps);
	} catch (error) {
		if (auth) await shares.revoke({ id: link.id }).catch(() => undefined);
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
				uploaded,
			}),
		);
		return;
	}
	console.log(`shared the latest results for ${short}: ${url}`);
	const days = Math.round((Date.parse(expiresAt) - Date.now()) / 86400000);
	console.log(
		`${audience({ repo, access })} can open it until ${expiresAt.slice(0, 16).replace("T", " ")} UTC (${claimUrl ? "72 hours" : `${days} days`})`,
	);
	if (claimUrl) console.log(`to keep it 30 days, open ${claimUrl} and sign in`);
}
export function configureShare(command: Command) {
	command
		.description("Share the latest results for a commit")
		.option("--commit <ref>", "commit to share", "HEAD")
		.option("--json", "print the link as JSON")
		.action(async (options) => {
			if (!options.commit || options.commit.startsWith("-"))
				command.error("invalid commit", { exitCode: 2 });
			await publish(options).catch(fail);
		});
	command
		.command("list")
		.description("List your links")
		.action(() => manage().catch(fail));
	command
		.command("revoke <link>")
		.description("Revoke a URL or prefix")
		.action((value) => manage(value).catch(fail));
}
