import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";

const bin = join(process.cwd(), "bin/lapdog.js");

test("init installs the skill, writes no config, and instructs a caller with no terminal", () => {
	const root = mkdtempSync(join(tmpdir(), "lapdog-init-"));
	onTestFinished(() => rmSync(root, { recursive: true, force: true }));
	execFileSync("git", ["init", "-q"], { cwd: root });

	const result = spawnSync(process.execPath, [bin, "init"], {
		cwd: root,
		encoding: "utf8",
	});

	expect(result.status, result.stderr).toBe(0);
	expect(result.stdout).toContain("Next, do this now:");
	expect(existsSync(join(root, "lapdog.yml"))).toBe(false);
	const skill = readFileSync("skills/lapdog/SKILL.md", "utf8");
	for (const dir of [".claude", ".agents"]) {
		expect(
			readFileSync(join(root, dir, "skills/lapdog/SKILL.md"), "utf8"),
		).toBe(skill);
	}
});
