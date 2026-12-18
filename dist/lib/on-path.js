import { access, constants, stat } from "node:fs/promises";
import { delimiter, join } from "node:path";
/** Whether an executable of this name is on PATH. */
export async function onPath(name) {
    const extensions = process.platform === "win32"
        ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";")
        : [""];
    for (const folder of (process.env.PATH ?? "").split(delimiter)) {
        for (const extension of folder ? extensions : []) {
            const file = join(folder, name + extension);
            try {
                await access(file, constants.X_OK);
                if ((await stat(file)).isFile())
                    return true;
            }
            catch {
                // Not here; try the next folder.
            }
        }
    }
    return false;
}
