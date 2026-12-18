import type { Command } from "commander";
import { configureLock, invoke, lockOptions } from "../lib/invoke.js";
import type { Options } from "./run.js";

export function configureScreens(command: Command): void {
	configureLock(command)
		.description(
			"Compare Storybook screenshots and report changes on a pull request",
		)
		.option("--head <ref>", "commit to compare", "HEAD")
		.option(
			"--base <ref>",
			"base commit (default: merge-base with origin's default branch)",
		)
		.option(
			"--storybook-config <path>",
			"tracked Storybook config file or directory",
			".storybook",
		)
		.option(
			"--storybook-output <dir>",
			"static Storybook build directory",
			"storybook-static",
		)
		.option(
			"--install-command <command>",
			"dependency install command (empty to skip)",
			"npm ci",
		)
		.option(
			"--build-command <command>",
			"Storybook build command",
			"npm run build-storybook",
		)
		.option(
			"--story-selector <selector>",
			"element to screenshot in each story",
			"#storybook-root",
		)
		.option(
			"--watch <paths...>",
			"capture only when these files or directory prefixes change",
			[],
		)
		.option("--install-browser", "install Chromium and exit")
		.option(
			"--with-deps",
			"install Chromium and its operating system dependencies",
		)
		.option("--pr <number>", "PR number (default: open PR for this branch)")
		.option("--dry-run", "write the report locally")
		.option("--no-upload", "skip uploading screenshots to Lapdog Cloud")
		.option("--no-cache", "re-capture both sides")
		.option("--out <dir>", "where to write the report and images")
		.action(
			({
				upload,
				...options
			}: Omit<Options, "noUpload"> & {
				upload?: boolean;
				lock?: string;
				noLock?: false;
			}) => {
				const locking = lockOptions(command, options);
				return invoke(
					async (ports) => {
						const { runScreens } = await import("./run.js");
						return runScreens(
							{ ...options, noUpload: upload === false },
							ports,
						);
					},
					{
						lock:
							options.installBrowser || options.withDeps ? undefined : locking,
						graceful: true,
					},
				);
			},
		);
}
