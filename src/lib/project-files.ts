// The files `lapdog init` reads and writes in the user's repository.
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export async function readText(path: string): Promise<string | undefined> {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

export async function listFiles(folder: string): Promise<string[]> {
	try {
		return await readdir(folder);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
}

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
