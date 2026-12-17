import type { Command } from "commander";
import { realPorts } from "../lib/ports.js";
import type { AuthCommandOptions } from "./run.js";

export function configureAuth(command: Command): void {
	command.description("Authenticate with lapdog Cloud");

	command
		.command("login")
		.description("Sign in using the browser device flow")
		.option(
			"--api-url <url>",
			"lapdog Cloud base URL (default: LAPDOG_API_URL or https://app.lapdog.globalunderdog.com)",
		)
		.action(async (options: AuthCommandOptions) => {
			const { runAuthLogin } = await import("./run.js");
			await runAuthLogin(options, realPorts());
		});

	command
		.command("status")
		.description("Check whether you are authenticated")
		.option(
			"--api-url <url>",
			"lapdog Cloud base URL (default: LAPDOG_API_URL or https://app.lapdog.globalunderdog.com)",
		)
		.action(async (options: AuthCommandOptions) => {
			const { runAuthStatus } = await import("./run.js");
			await runAuthStatus(options, realPorts());
		});
}
