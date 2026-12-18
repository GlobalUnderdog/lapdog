// The files `lapdog init` writes in the user's repository.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
export async function writeText(path, text) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
}
// The build copies it: pnpm asks to approve a package with a skills/ folder, then gitignores what init wrote.
/** The skill shipped inside this package. */
export function packagedSkill() {
    return readFile(join(import.meta.dirname, "../lapdog-skill.md"), "utf8");
}
