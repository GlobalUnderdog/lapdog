// CLIs of the agents @vercel/detect-agent lists as supported, and how each starts an interactive session on a prompt.
export const AGENT_CLIS: { bin: string; command: (prompt: string) => string }[] =
	[
		{ bin: "claude", command: (p) => `claude "${p}"` },
		{ bin: "codex", command: (p) => `codex "${p}"` },
		{ bin: "cursor-agent", command: (p) => `cursor-agent "${p}"` },
		{ bin: "gemini", command: (p) => `gemini -i "${p}"` },
		{ bin: "copilot", command: (p) => `copilot -i "${p}"` },
		{ bin: "opencode", command: (p) => `opencode --prompt "${p}"` },
		{ bin: "agy", command: (p) => `agy -i "${p}"` },
		{ bin: "auggie", command: (p) => `auggie "${p}"` },
		{ bin: "devin", command: (p) => `devin -- "${p}"` },
	];
