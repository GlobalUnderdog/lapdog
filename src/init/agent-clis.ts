// The coding agent CLIs `lapdog init` can suggest, and how each starts an interactive session on a prompt.
export const AGENT_CLIS: {
	bin: string;
	command: (prompt: string) => string;
}[] = [
	{ bin: "claude", command: (p) => `claude "${p}"` },
	{ bin: "codex", command: (p) => `codex "${p}"` },
	{ bin: "cursor-agent", command: (p) => `cursor-agent "${p}"` },
	{ bin: "gemini", command: (p) => `gemini -i "${p}"` },
	{ bin: "copilot", command: (p) => `copilot -i "${p}"` },
	{ bin: "opencode", command: (p) => `opencode --prompt "${p}"` },
	{ bin: "pi", command: (p) => `pi "${p}"` },
	{ bin: "droid", command: (p) => `droid "${p}"` },
	{ bin: "qwen", command: (p) => `qwen -i "${p}"` },
	{ bin: "goose", command: (p) => `goose run -s -t "${p}"` },
];
