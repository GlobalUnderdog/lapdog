import dedent from "dedent";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import {
	ACT_DEFAULT_IMAGE,
	scanWorkflow,
	trimWorkflow,
} from "./workflow-scan.js";

describe("scanWorkflow", () => {
	it("maps runnable Linux jobs to namespaced Checks with depends_on and timeouts", () => {
		const yaml = dedent`
			name: CI
			on:
			  push:
			    branches: [main]
			  pull_request:
			jobs:
			  lint:
			    runs-on: ubuntu-latest
			    timeout-minutes: 5
			    steps:
			      - run: pnpm lint
			  test:
			    runs-on: ubuntu-24.04
			    needs: lint
			    steps:
			      - run: pnpm test
			  build:
			    runs-on: ubuntu-latest
			    needs: [lint, test]
			    timeout-minutes: 10
			    steps:
			      - run: pnpm build
		`;
		const scanned = scanWorkflow(".github/workflows/ci.yml", yaml);
		expect(scanned.workflowFile).toBe("ci.yml");
		expect(scanned.event).toBe("pull_request");
		expect(scanned.notRun).toEqual([]);
		expect(scanned.checks).toEqual([
			{ name: "ci.yml/lint", timeout: 300, depends_on: [] },
			{ name: "ci.yml/test", timeout: 1800, depends_on: ["ci.yml/lint"] },
			{
				name: "ci.yml/build",
				timeout: 600,
				depends_on: ["ci.yml/lint", "ci.yml/test"],
			},
		]);
		expect(scanned.platforms).toEqual([
			{ label: "ubuntu-latest", image: ACT_DEFAULT_IMAGE },
			{ label: "ubuntu-24.04", image: ACT_DEFAULT_IMAGE },
		]);
		expect(scanned.images).toEqual([ACT_DEFAULT_IMAGE]);
	});

	it("selects push event when workflow does not trigger on pull_request", () => {
		const yaml = dedent`
			on: push
			jobs:
			  test:
			    runs-on: ubuntu-latest
			    steps:
			      - run: echo hi
		`;
		expect(scanWorkflow("ci.yml", yaml).event).toBe("push");
	});

	it("marks macOS and Windows jobs (direct, array, and matrix) as Not Run", () => {
		const yaml = dedent`
			on: [pull_request]
			jobs:
			  linux:
			    runs-on: ubuntu-latest
			    steps:
			      - run: echo ok
			  mac:
			    runs-on: macos-latest
			    steps:
			      - run: echo mac
			  win:
			    runs-on: [self-hosted, windows-2022]
			    steps:
			      - run: echo win
			  matrix-os:
			    runs-on: \${{ matrix.os }}
			    strategy:
			      matrix:
			        os: [ubuntu-latest, macos-14]
			    steps:
			      - run: echo matrix
			  matrix-include:
			    runs-on: \${{ matrix.os }}
			    strategy:
			      matrix:
			        os: [ubuntu-latest]
			        include:
			          - os: windows-latest
			    steps:
			      - run: echo include
		`;
		const scanned = scanWorkflow(".github/workflows/ci.yml", yaml);
		expect(scanned.checks.map((c) => c.name)).toEqual(["ci.yml/linux"]);
		expect(scanned.notRun).toEqual([
			{ job: "ci.yml/mac", jobId: "mac", reason: "runs-on macos-latest" },
			{ job: "ci.yml/win", jobId: "win", reason: "runs-on windows-2022" },
			{
				job: "ci.yml/matrix-os",
				jobId: "matrix-os",
				reason: "runs-on macos-14",
			},
			{
				job: "ci.yml/matrix-include",
				jobId: "matrix-include",
				reason: "runs-on windows-latest",
			},
		]);
	});

	it("marks jobs referencing secrets other than GITHUB_TOKEN as Not Run", () => {
		const yaml = dedent`
			on: pull_request
			jobs:
			  ok-token:
			    runs-on: ubuntu-latest
			    env:
			      GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
			    steps:
			      - run: echo ok
			  step-secret:
			    runs-on: ubuntu-latest
			    steps:
			      - run: pnpm e2e
			        env:
			          DATABASE_URL: \${{ secrets.DATABASE_URL }}
			  with-secret:
			    runs-on: ubuntu-latest
			    steps:
			      - uses: some/action@v1
			        with:
			          token: \${{ secrets.NPM_TOKEN }}
			  service-secret:
			    runs-on: ubuntu-latest
			    services:
			      db:
			        image: postgres:16
			        env:
			          POSTGRES_PASSWORD: \${{ secrets.DB_PASS }}
			    steps:
			      - run: echo hi
			  if-secret:
			    runs-on: ubuntu-latest
			    if: \${{ secrets.DEPLOY_KEY != '' }}
			    steps:
			      - run: echo deploy
			  bracket-secret:
			    runs-on: ubuntu-latest
			    env:
			      KEY: \${{ secrets['API_KEY'] }}
			    steps:
			      - run: echo key
		`;
		const scanned = scanWorkflow("ci.yml", yaml);
		expect(scanned.checks.map((c) => c.name)).toEqual(["ci.yml/ok-token"]);
		expect(scanned.notRun).toEqual([
			{
				job: "ci.yml/step-secret",
				jobId: "step-secret",
				reason: "needs secret DATABASE_URL",
			},
			{
				job: "ci.yml/with-secret",
				jobId: "with-secret",
				reason: "needs secret NPM_TOKEN",
			},
			{
				job: "ci.yml/service-secret",
				jobId: "service-secret",
				reason: "needs secret DB_PASS",
			},
			{
				job: "ci.yml/if-secret",
				jobId: "if-secret",
				reason: "needs secret DEPLOY_KEY",
			},
			{
				job: "ci.yml/bracket-secret",
				jobId: "bracket-secret",
				reason: "needs secret API_KEY",
			},
		]);
	});

	it("marks jobs whose if: excludes forks as Not Run", () => {
		const yaml = dedent`
			on: pull_request
			jobs:
			  fork-check-1:
			    runs-on: ubuntu-latest
			    if: github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository
			    steps:
			      - run: echo no-fork
			  fork-check-2:
			    runs-on: ubuntu-latest
			    if: "!github.event.pull_request.head.repo.fork"
			    steps:
			      - run: echo no-fork
			  fork-check-3:
			    runs-on: ubuntu-latest
			    if: github.event.pull_request.head.repo.fork == false
			    steps:
			      - run: echo no-fork
		`;
		const scanned = scanWorkflow("ci.yml", yaml);
		expect(scanned.checks).toEqual([]);
		expect(scanned.notRun).toEqual([
			{
				job: "ci.yml/fork-check-1",
				jobId: "fork-check-1",
				reason: "excludes forks",
			},
			{
				job: "ci.yml/fork-check-2",
				jobId: "fork-check-2",
				reason: "excludes forks",
			},
			{
				job: "ci.yml/fork-check-3",
				jobId: "fork-check-3",
				reason: "excludes forks",
			},
		]);
	});

	it("propagates Not Run transitively through needs:", () => {
		const yaml = dedent`
			on: pull_request
			jobs:
			  deploy:
			    runs-on: ubuntu-latest
			    needs: verify
			    steps:
			      - run: echo deploy
			  verify:
			    runs-on: ubuntu-latest
			    needs: e2e
			    steps:
			      - run: echo verify
			  e2e:
			    runs-on: ubuntu-latest
			    env:
			      DATABASE_URL: \${{ secrets.DATABASE_URL }}
			    steps:
			      - run: echo e2e
		`;
		const scanned = scanWorkflow("ci.yml", yaml);
		expect(scanned.checks).toEqual([]);
		expect(scanned.notRun).toEqual([
			{
				job: "ci.yml/deploy",
				jobId: "deploy",
				reason: "needs verify, which is not run",
			},
			{
				job: "ci.yml/verify",
				jobId: "verify",
				reason: "needs e2e, which is not run",
			},
			{
				job: "ci.yml/e2e",
				jobId: "e2e",
				reason: "needs secret DATABASE_URL",
			},
		]);
	});

	it("counts matrix legs and collects service images", () => {
		const yaml = dedent`
			on: pull_request
			jobs:
			  test:
			    runs-on: ubuntu-latest
			    services:
			      postgres:
			        image: postgres:16-alpine
			    strategy:
			      matrix:
			        node: [20, 22]
			        target: [esm, cjs]
			        exclude:
			          - node: 20
			            target: cjs
			        include:
			          - node: 22
			            target: esm
			            extra: true
			          - node: 24
			            target: esm
			    steps:
			      - run: pnpm test
		`;
		const scanned = scanWorkflow("ci.yml", yaml);
		// (2*2) - 1 excluded + 1 new included (the other augmented an existing leg) = 4
		expect(scanned.matrixLegs.get("ci.yml/test")).toBe(4);
		expect(scanned.images).toEqual([ACT_DEFAULT_IMAGE, "postgres:16-alpine"]);
	});

	it("rejects invalid YAML and workflows without jobs", () => {
		expect(() => scanWorkflow("bad.yml", ":\n\t[invalid")).toThrow(
			"error: bad.yml: invalid YAML",
		);
		expect(() => scanWorkflow("empty.yml", "on: push\n")).toThrow(
			"error: empty.yml: workflow has no jobs",
		);
	});
});

describe("trimWorkflow", () => {
	it("keeps only planned jobs, preserves comments, and adds default timeout-minutes", () => {
		const yaml = dedent`
			# top comment
			name: CI
			on: pull_request
			jobs:
			  lint:
			    runs-on: ubuntu-latest
			    timeout-minutes: 5
			    steps:
			      - run: pnpm lint
			  test:
			    runs-on: ubuntu-latest
			    needs: lint
			    steps:
			      - run: pnpm test
			  e2e:
			    runs-on: ubuntu-latest
			    steps:
			      - run: pnpm e2e
		`;
		const trimmed = trimWorkflow(yaml, new Set(["lint", "test"]));
		expect(trimmed).toContain("# top comment");
		const parsed = YAML.parse(trimmed) as {
			jobs: Record<string, { "timeout-minutes"?: number }>;
		};
		expect(Object.keys(parsed.jobs)).toEqual(["lint", "test"]);
		expect(parsed.jobs.lint["timeout-minutes"]).toBe(5);
		expect(parsed.jobs.test["timeout-minutes"]).toBe(30);
	});
});
