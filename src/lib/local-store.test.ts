import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { localStore } from "./local-store.js";

function folder() {
	const dir = mkdtempSync(join(tmpdir(), "lapdog-store-"));
	onTestFinished(() => rmSync(dir, { force: true, recursive: true }));
	return dir;
}
const record = { version: 1 };
test("reads records by id or unique prefix", () => {
	const dir = folder();
	const store = localStore(dir);
	const id = store.write(record, []);
	expect(store.read(id)).toEqual({ id, record });
	expect(store.read(id.slice(0, 3))).toEqual({ id, record });
	mkdirSync(join(dir, `${id}a`));
	expect(() => store.read(id.slice(0, 3))).toThrow(/ambiguous/);
	expect(() => store.read("../")).toThrow(/no record/);
});
test("a failed write publishes nothing and cleans staging files", () => {
	const dir = folder();
	const file = {
		name: "file",
		bytes: Buffer.from("data"),
		mediaType: "text/plain",
	};
	expect(() => localStore(dir).write(record, [file, file])).toThrow();
	expect(readdirSync(dir)).toEqual([]);
});
