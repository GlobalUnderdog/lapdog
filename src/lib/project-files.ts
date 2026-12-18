// The files `lapdog init` writes in the user's repository.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export async function writeText(path: string, text: string): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, text);
}

/** The skill shipped inside this package; `src/lib` and `dist/lib` sit at the same depth. */
export function packagedSkill(): Promise<string> {
	return readFile(
		join(import.meta.dirname, "../../skills/lapdog/SKILL.md"),
		"utf8",
	);
}
