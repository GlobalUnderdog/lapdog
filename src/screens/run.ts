import { createHash } from "node:crypto";
import { isAbsolute, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { RepoContext } from "../core/ports.js";
import type { CommandPorts } from "../lib/ports.js";
import { repoSlug } from "../lib/repo-context.js";
import {
	buildStorybook,
	captureStories,
	manifestSchema,
	renderSentinel,
	type StorybookOptions,
} from "./capture.js";
import { compareStories, type StoryResult } from "./compare.js";
import { touchesUi } from "./paths.js";
import { publishReport } from "./publish.js";
import { buildReport } from "./report.js";

const hash = (input: string | Buffer) =>
	createHash("sha256").update(input).digest("hex").slice(0, 12);

function repositoryPath(path: string): string {
	const relative = posix
		.normalize(path.replaceAll("\\", "/"))
		.replace(/\/+$/, "");
	if (
		!relative ||
		relative === "." ||
		isAbsolute(path) ||
		relative.startsWith("/") ||
		relative === ".." ||
		relative.startsWith("../")
	)
		throw new Error(`Expected a path inside the repository: ${path}`);
	return relative;
}

export type Options = {
	storybookConfig: string;
	storybookOutput: string;
	installCommand: string;
	buildCommand: string;
	storySelector: string;
	watch: string[];
	installBrowser?: boolean;
	withDeps?: boolean;
	head: string;
	base?: string;
	pr?: string;
	dryRun?: boolean;
	noUpload?: boolean;
	cache: boolean;
	out?: string;
};

export async function runScreens(options: Options, ports: CommandPorts) {
	const log = ports.timestampedLog(ports.monotonicTime());
	const { mkdir, writeFile } = ports.files;
	const { git, signal } = ports;

	if (options.installBrowser || options.withDeps) {
		const cli = fileURLToPath(
			new URL("./cli.js", import.meta.resolve("playwright/package.json")),
		);
		const args = [
			cli,
			"install",
			...(options.withDeps ? ["--with-deps"] : []),
			"chromium",
		];
		return ports.runNodeCli(args);
	}

	const storybook = {
		config: repositoryPath(options.storybookConfig),
		output: repositoryPath(options.storybookOutput),
		installCommand: options.installCommand,
		buildCommand: options.buildCommand,
		selector: options.storySelector,
	};
	const watch = options.watch.map(
		(path) => repositoryPath(path) + (path.endsWith("/") ? "/" : ""),
	);
	const { context, base, head } = await resolveComparison(options, ports);
	const { root: repo, branch, repo: github } = context;
	log(`base ${base.slice(0, 7)} → head ${head.slice(0, 7)}`);
	const pr = await resolvePullRequest(options.pr, context, head, ports);

	const commonDir = resolve(repo, await git.commonDir(repo));
	const cache = join(
		ports.platform.homedir(),
		".cache/lapdog",
		"screens",
		hash(commonDir),
		hash(JSON.stringify(storybook)),
	);
	const outDir =
		options.out ??
		join(cache, "out", `${head.slice(0, 7)}-${base.slice(0, 7)}`);
	const comparison = {
		repo,
		storybook,
		watch,
		cache,
		outDir,
		base,
		head,
		useCache: options.cache,
	};
	const { results, note } = await captureComparison(comparison, ports, log);

	signal.throwIfAborted();
	const store = await ports.createCLIStore({ cwd: repo, context });
	if (github && pr) await publishReport(github, { results, outDir }, ports.gh);
	const written = await store.writeScreens({
		repo: github ? repoSlug(github) : undefined,
		branch: branch || undefined,
		baseSha: base,
		headSha: head,
		note,
		storybookConfig: storybook.config,
		results,
		outDir,
		noUpload: !(github && pr) || Boolean(options.noUpload),
	});
	if (written.uploadError) {
		ports.log(
			`warning: results not uploaded (${written.uploadError}); a signed-in rerun will not reuse them`,
		);
	}
	if (!(github && pr)) {
		await mkdir(outDir, { recursive: true });
		const report = join(outDir, "comment.md");
		await writeFile(
			report,
			buildReport(base, head, results, (file) => file, note),
		);
		log(`dry run: ${report}`);
		return;
	}

	signal.throwIfAborted();
	const comment = await ports.postPrComment(repoSlug(github), branch, head, {
		pr,
		store,
	});
	if (comment) log(`comment: ${comment.url}`);
}

async function resolveComparison(options: Options, ports: CommandPorts) {
	const { git, signal } = ports;
	const context = await ports.repoContext({
		github: !options.dryRun,
		defaultBranch: !options.base,
		offline: options.dryRun,
	});
	const { root: repo, defaultBranch } = context;
	signal.throwIfAborted();
	if (defaultBranch && !options.dryRun)
		await git.fetchOriginBranch(repo, defaultBranch);
	const head =
		options.head === "HEAD"
			? context.head
			: await git.resolveCommit(repo, options.head);
	const base = options.base
		? await git.resolveCommit(repo, options.base)
		: await git.mergeBase(repo, `origin/${defaultBranch}`, head);
	return { context, base, head };
}

async function resolvePullRequest(
	requested: string | undefined,
	{ repo: github, branch }: RepoContext,
	head: string,
	ports: CommandPorts,
) {
	if (!github) return undefined;
	if (!(branch || requested))
		throw new Error("switch to a branch or pass --pr when publishing screens");
	await ports.requirePushed(github, head).catch(() => {
		throw new Error(
			`push ${head.slice(0, 7)} to GitHub before publishing screens`,
		);
	});
	ports.signal.throwIfAborted();
	const pr = requested
		? Number(requested)
		: await ports.gh.findPullRequest(github, branch);
	if (!(pr && Number.isSafeInteger(pr)) || pr < 1)
		throw new Error(`no valid PR number for ${branch}; open one or pass --pr`);

	return pr;
}

type Comparison = {
	repo: string;
	storybook: StorybookOptions;
	watch: string[];
	cache: string;
	outDir: string;
	base: string;
	head: string;
	useCache: boolean;
};

async function captureComparison(
	comparison: Comparison,
	ports: CommandPorts,
	log: (line: string) => void,
): Promise<{ results: StoryResult[]; note?: string }> {
	const { repo, storybook, base, head, watch } = comparison;
	const changed = await ports.git.diffPaths(repo, base, head);
	if (!touchesUi(changed, watch))
		return {
			results: [],
			note: "Skipped capture because no watched files changed.",
		};

	const [baseHasStories, headHasStories] = await Promise.all([
		ports.git.hasTrackedPath(repo, base, storybook.config),
		ports.git.hasTrackedPath(repo, head, storybook.config),
	]);
	if (!(baseHasStories || headHasStories))
		return {
			results: [],
			note: "Neither commit has a Storybook at the configured path.",
		};

	const note = baseHasStories
		? headHasStories
			? undefined
			: "The head commit has no Storybook. Existing base stories are shown as removed."
		: "The base commit has no Storybook. Existing head stories are shown as added.";
	const results = await captureBoth(
		comparison,
		{ baseHasStories, headHasStories },
		ports,
		log,
	);
	return { results, note };
}

async function captureBoth(
	{ repo, storybook, base, head, cache, outDir, useCache }: Comparison,
	{
		baseHasStories,
		headHasStories,
	}: { baseHasStories: boolean; headHasStories: boolean },
	ports: CommandPorts,
	log: (line: string) => void,
) {
	const { mkdir, readFile, rm, writeFile } = ports.files;
	const { signal } = ports;
	await mkdir(cache, { recursive: true });
	signal.throwIfAborted();
	const { chromium } = await import("playwright");
	const browser = await chromium.launch();
	const closeBrowser = () => void browser.close().catch(() => undefined);
	signal.addEventListener("abort", closeBrowser, { once: true });
	try {
		signal.throwIfAborted();
		const captureCode = await readFile(
			new URL("./capture.js", import.meta.url),
			"utf8",
		);
		const key = hash(
			[
				captureCode,
				browser.version(),
				chromium.executablePath(),
				ports.platform.name,
				ports.platform.arch(),
			].join("\n"),
		);
		const sentinel = await renderSentinel(browser);
		const sentinelFile = join(cache, `sentinel-${key}.png`);
		const previous = await readFile(sentinelFile).catch(() => undefined);
		const captures = join(cache, "stories", key);
		if (previous && !previous.equals(sentinel)) {
			await rm(captures, { recursive: true, force: true });
		}
		await writeFile(sentinelFile, sentinel);

		const capture = async (
			side: "base" | "head",
			sha: string,
			present: boolean,
		) => {
			const dir = join(captures, sha);
			if (!present) return { manifest: [], dir };
			const manifestFile = join(dir, "manifest.json");
			const cached =
				useCache &&
				(await readFile(manifestFile, "utf8").catch(() => undefined));
			if (cached) {
				log(`${side}: cached capture`);
				return {
					manifest: manifestSchema.parse(JSON.parse(cached)),
					dir,
				};
			}
			const build = await buildStorybook(
				repo,
				join(cache, "worktrees", side),
				sha,
				storybook,
				(message) => log(`${side}: ${message}`),
				ports,
			);
			signal.throwIfAborted();
			await rm(manifestFile, { force: true });
			const manifest = await captureStories(
				browser,
				build,
				dir,
				storybook.selector,
			);
			log(`${side}: captured ${manifest.length} stories`);
			return { manifest, dir };
		};
		// Keep the browser and cache lock until both captures finish, even on failure.
		const [before, after] = await Promise.allSettled([
			capture("base", base, baseHasStories),
			capture("head", head, headHasStories),
		]);
		if (before.status === "rejected") throw before.reason;
		if (after.status === "rejected") throw after.reason;
		await mkdir(outDir, { recursive: true });
		const results = await compareStories(before.value, after.value, outDir);
		log(`${results.length} changed stories`);
		return results;
	} finally {
		signal.removeEventListener("abort", closeBrowser);
		await browser.close();
	}
}
