import { describe, expect, test } from "vitest";
import type { CommandPorts } from "../lib/ports.js";
import { init, SETUP_PROMPT } from "./init.js";

async function run(options: {
	isTTY: boolean;
	agent?: boolean;
	installed?: string[];
}) {
	let out = "";
	await init({
		cwd: "/repo",
		isTTY: options.isTTY,
		isAgent: async () => options.agent ?? false,
		onPath: async (bin: string) => options.installed?.includes(bin) ?? false,
		print: (line: string) => {
			out += `${line}\n`;
		},
		git: {
			repositoryRoot: async () => "/repo",
			isIgnored: async () => false,
		},
		files: {
			packagedSkill: async () => "skill",
			writeText: async () => undefined,
		},
	} as unknown as CommandPorts);
	return out;
}

describe("init", () => {
	test("gives a person a command for each installed agent CLI", async () => {
		const out = await run({ isTTY: true, installed: ["gemini", "claude"] });
		expect(out).toContain(`claude "${SETUP_PROMPT}"`);
		expect(out).toContain(`gemini -i "${SETUP_PROMPT}"`);
		expect(out).not.toContain("codex");
	});

	test("gives a person the prompt to paste when no agent CLI is found", async () => {
		expect(await run({ isTTY: true })).toContain("paste this");
	});

	test.each([{ isTTY: false }, { isTTY: true, agent: true }])(
		"instructs an agent directly: %o",
		async (options) => {
			const out = await run({ ...options, installed: ["claude"] });
			expect(out).toContain(`do this now:\n${SETUP_PROMPT}`);
			expect(out).not.toContain('claude "');
		},
	);
});
