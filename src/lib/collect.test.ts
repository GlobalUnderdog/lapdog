import {
	mkdtempSync,
	rmSync,
	symlinkSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { MAX_LOG_BYTES } from "../cloud/contract.js";
import { MAX_RECORD_BYTES } from "../core/attachment.js";
import { collect } from "./collect.js";

test("collects regular files by extension and skips logs and files over budget", () => {
	const dir = mkdtempSync(join(tmpdir(), "lapdog-files-"));
	const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
	onTestFinished(() => {
		warn.mockRestore();
		rmSync(dir, { recursive: true, force: true });
	});
	writeFileSync(join(dir, "report.JSON"), "{}");
	symlinkSync("report.JSON", join(dir, "link"));
	for (const [name, size] of [
		["large.log", MAX_LOG_BYTES + 1],
		["large.zip", MAX_RECORD_BYTES],
	] as const) {
		const path = join(dir, name);
		writeFileSync(path, "");
		truncateSync(path, size);
	}
	const log = {
		name: "output.log",
		bytes: Buffer.from("ok"),
		mediaType: "text/plain",
	};
	expect(collect(dir, [log])).toEqual([
		log,
		{
			name: "report.JSON",
			bytes: Buffer.from("{}"),
			mediaType: "application/json",
		},
	]);
	expect(warn).toHaveBeenCalledTimes(2);
});
