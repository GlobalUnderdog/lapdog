import { invoke } from "../lib/invoke.js";
export function configureAuth(command) {
    command.description("Authenticate with lapdog Cloud");
    command
        .command("login")
        .description("Sign in using the browser device flow")
        .option("--api-url <url>", "lapdog Cloud base URL (default: LAPDOG_API_URL or https://app.lapdog.globalunderdog.com)")
        .action((options) => invoke(async (ports) => {
        const { runAuthLogin } = await import("./run.js");
        return runAuthLogin(options, ports);
    }, { graceful: true }));
    command
        .command("status")
        .description("Check whether you are authenticated")
        .option("--api-url <url>", "lapdog Cloud base URL (default: LAPDOG_API_URL or https://app.lapdog.globalunderdog.com)")
        .action((options) => invoke(async (ports) => {
        const { runAuthStatus } = await import("./run.js");
        return runAuthStatus(options, ports);
    }, { graceful: true }));
}
