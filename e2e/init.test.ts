import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import YAML from "yaml";
import { ConfigSchema } from "../src/lib/check-config.ts";

const bin = join(process.cwd(), "bin/lapdog.js");

test("init writes a valid lapdog.yml, installs the skill, and keeps an edited config", () => {
	const root = mkdtempSync(join(tmpdir(), "lapdog-init-"));
	onTestFinished(() => rmSync(root, { recursive: true, force: true }));
	execFileSync("git", ["init", "-q"], { cwd: root });
	writeFileSync(
		join(root, "package.json"),
		JSON.stringify({ scripts: { lint: "eslint .", build: "tsc" } }),
	);
	const init = () =>
		spawnSync(process.execPath, [bin, "init", "--install-skill"], {
			cwd: root,
			encoding: "utf8",
		});
	const read = (path: string) => readFileSync(join(root, path), "utf8");

	const first = init();
	expect(first.status, first.stderr).toBe(0);
	expect(first.stdout).toContain("2 Checks: lint, build");
	expect(first.stdout).toContain("npx lapdog checks");
	expect(
		ConfigSchema.parse(YAML.parse(read("lapdog.yml"))).checks,
	).toHaveLength(2);
	const skill = readFileSync("skills/lapdog/SKILL.md", "utf8");
	expect(read(".claude/skills/lapdog/SKILL.md")).toBe(skill);
	expect(read(".agents/skills/lapdog/SKILL.md")).toBe(skill);

	writeFileSync(join(root, "lapdog.yml"), "checks: []\n");
	const second = init();
	expect(second.stdout).toContain("kept the existing lapdog.yml");
	expect(read("lapdog.yml")).toBe("checks: []\n");
});
