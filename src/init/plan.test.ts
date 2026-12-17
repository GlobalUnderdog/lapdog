import { describe, expect, test } from "vitest";
import {
	packageManager,
	planChecks,
	renderConfig,
	uncovered,
	workflowCommands,
} from "./plan.js";

describe("init plan", () => {
	test("picks the declared package manager, then the lockfile, then npm", () => {
		expect(packageManager("yarn@4.0.0", new Set(["pnpm-lock.yaml"]))).toBe(
			"yarn",
		);
		expect(packageManager(undefined, new Set(["bun.lock"]))).toBe("bun");
		expect(packageManager(undefined, new Set())).toBe("npm");
	});

	test("makes Checks of verifying scripts only, callers after callees", () => {
		const checks = planChecks(
			{
				dev: "next dev",
				deploy: "vercel",
				build: "tsc",
				"test:e2e": "pnpm build && vitest run e2e/",
				lint: "biome check .",
				verify: "pnpm lint && pnpm build",
				test: 'echo "Error: no test specified" && exit 1',
			},
			"pnpm",
		);
		expect(checks).toEqual([
			{ name: "lint", command: "pnpm run lint", depends_on: [] },
			{ name: "build", command: "pnpm run build", depends_on: [] },
			{
				name: "test-e2e",
				command: "pnpm run test:e2e",
				depends_on: ["build"],
			},
		]);
	});

	test("lists workflow commands that no Check covers", () => {
		const commands = workflowCommands([
			"on: pull_request\njobs:\n  ci:\n    steps:\n      - run: pnpm install --frozen-lockfile\n      - run: |\n          pnpm lint\n          node scripts/verify.mjs\n",
			"on: schedule\njobs:\n  nightly:\n    steps:\n      - run: ./nightly.sh\n",
			": not yaml",
		]);
		const checks = planChecks({ lint: "biome check ." }, "pnpm");
		const missing = uncovered(commands, checks);
		expect(missing).toEqual(["node scripts/verify.mjs"]);
		expect(renderConfig(checks, missing)).toContain(
			"#   node scripts/verify.mjs",
		);
	});
});
