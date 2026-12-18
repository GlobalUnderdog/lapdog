export function formatUploadSummary({
	checks,
	screens,
	runs,
	short,
}: {
	checks: number;
	screens: boolean;
	runs: number;
	short: string;
}): string {
	const parts: string[] = [];
	if (checks > 0) {
		parts.push(`${checks} Check log${checks === 1 ? "" : "s"}`);
	}
	if (screens) {
		parts.push("1 screens comparison");
	}
	if (runs > 0) {
		parts.push(`${runs} run${runs === 1 ? "" : "s"}`);
	}
	const joined =
		parts.length <= 1
			? (parts[0] ?? "")
			: `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
	return `uploading ${joined} for ${short}`;
}
