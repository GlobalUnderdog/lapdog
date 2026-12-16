import { randomBytes } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Attachment } from "../core/attachment.js";

export function localStore(dir: string) {
	return {
		read(prefix: string) {
			const ids =
				/^[a-f0-9]+$/.test(prefix) && existsSync(dir)
					? readdirSync(dir).filter(
							(id) => /^[a-f0-9]+$/.test(id) && id.startsWith(prefix),
						)
					: [];
			if (ids.length === 0) throw new Error(`no record matching ${prefix}`);
			if (ids.length > 1) throw new Error(`ambiguous record prefix ${prefix}`);
			const id = ids[0];
			const record: unknown = JSON.parse(
				readFileSync(join(dir, id, "record.json"), "utf8"),
			);
			return { id, record };
		},
		forCommit(commit: string) {
			const matches: Array<{ id: string; record: unknown }> = [];
			for (const id of existsSync(dir) ? readdirSync(dir).sort() : []) {
				if (!/^[a-f0-9]+$/.test(id)) continue;
				const path = join(dir, id, "record.json");
				if (!existsSync(path)) continue;
				const record = JSON.parse(readFileSync(path, "utf8"));
				if (record?.commit === commit) {
					matches.push({ id, record });
				}
			}
			return matches;
		},
		latest(commit: string, name: string) {
			let latest:
				| { id: string; record: unknown; startedAt: string }
				| undefined;
			for (const id of existsSync(dir) ? readdirSync(dir).sort() : []) {
				if (!/^[a-f0-9]+$/.test(id)) continue;
				const path = join(dir, id, "record.json");
				if (!existsSync(path)) continue;
				const record = JSON.parse(readFileSync(path, "utf8"));
				if (
					record?.commit === commit &&
					record.name === name &&
					typeof record.startedAt === "string" &&
					(!latest ||
						Date.parse(record.startedAt) >= Date.parse(latest.startedAt))
				)
					latest = { id, record, startedAt: record.startedAt };
			}
			return latest && { id: latest.id, record: latest.record };
		},
		write(record: unknown, files: Attachment[]) {
			mkdirSync(dir, { recursive: true });
			const id = randomBytes(5).toString("hex");
			const temp = mkdtempSync(join(dir, ".tmp-"));
			try {
				mkdirSync(join(temp, "attachments"));
				for (const file of files) {
					if (file.name.includes("/") || file.name === "..")
						throw new Error("invalid attachment name");
					writeFileSync(join(temp, "attachments", file.name), file.bytes, {
						flag: "wx",
					});
				}
				writeFileSync(
					join(temp, "record.json"),
					JSON.stringify(record, null, 2),
				);
				renameSync(temp, join(dir, id));
				return id;
			} finally {
				rmSync(temp, { recursive: true, force: true });
			}
		},
	};
}
