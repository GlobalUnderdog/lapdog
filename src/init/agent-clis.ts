// Every coding agent CLI with a command that starts an interactive session on a prompt.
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
	{ bin: "agy", command: (p) => `agy -i "${p}"` },
	{ bin: "auggie", command: (p) => `auggie "${p}"` },
	{ bin: "devin", command: (p) => `devin -- "${p}"` },
	{ bin: "pi", command: (p) => `pi "${p}"` },
	{ bin: "droid", command: (p) => `droid "${p}"` },
	{ bin: "qwen", command: (p) => `qwen -i "${p}"` },
	{ bin: "goose", command: (p) => `goose run -s -t "${p}"` },
	{ bin: "kiro-cli", command: (p) => `kiro-cli chat "${p}"` },
	{ bin: "cline", command: (p) => `cline --auto-approve false -i "${p}"` },
	{ bin: "grok", command: (p) => `grok "${p}"` },
	{ bin: "vibe", command: (p) => `vibe "${p}"` },
	{ bin: "openhands", command: (p) => `openhands -t "${p}"` },
	// Amp takes no prompt argument; piped text opens the TUI and is submitted.
	{ bin: "amp", command: (p) => `echo "${p}" | amp` },
	{ bin: "kilo", command: (p) => `kilo --prompt "${p}"` },
	{ bin: "cn", command: (p) => `cn "${p}"` },
];
