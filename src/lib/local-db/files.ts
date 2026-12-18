import { randomUUID } from "node:crypto";
import {
	copyFile,
	mkdir,
	mkdtemp,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Attachment } from "../../core/attachment.js";
import type { artifact } from "./schema.js";

type FileInput =
	| Attachment
	| { name: string; source: string; githubUrl?: string; mediaType: string };

export async function stageFiles(
	root: string,
	producer: "checks" | "run" | "screens",
	id: string,
	files: FileInput[],
) {
	const directory = join(root, producer);
	await mkdir(directory, { recursive: true });
	const temp = await mkdtemp(join(directory, ".tmp-"));
	const rows = new Map<string, typeof artifact.$inferInsert>();
	try {
		for (const file of files) {
			const { name, mediaType } = file;
			if (
				(producer !== "checks" && name.includes("/")) ||
				name.includes("\\") ||
				name.split("/").some((part) => !part || part === "." || part === "..")
			)
				throw new Error("invalid attachment name");
			if (rows.has(name)) throw new Error("duplicate attachment name");
			const path = join(temp, name);
			await mkdir(dirname(path), { recursive: true });
			if ("source" in file) await copyFile(file.source, path);
			else await writeFile(path, file.bytes, { flag: "wx" });
			rows.set(name, {
				id: randomUUID(),
				pathname: [producer, id, name].join("/"),
				contentType: mediaType,
				githubUrl: "source" in file ? file.githubUrl : undefined,
				sizeBytes: (await stat(path)).size,
			});
		}
		await rename(temp, join(directory, id));
		return rows;
	} finally {
		await rm(temp, { recursive: true, force: true });
	}
}
