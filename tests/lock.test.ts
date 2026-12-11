import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { LOCK_ENV, resolveLockPath } from "../src/checks/lock.js";

describe("resolveLockPath", () => {
	const home = homedir();

	test("defaults to ~/.cache/lapdog.lock", () => {
		expect(resolveLockPath(undefined, {}, home)).toBe(
			join(home, ".cache", "lapdog.lock"),
		);
	});

	test("the env var overrides the default, --lock overrides both", () => {
		expect(
			resolveLockPath(undefined, { [LOCK_ENV]: "/tmp/a.lock" }, home),
		).toBe("/tmp/a.lock");
		expect(
			resolveLockPath("/tmp/b.lock", { [LOCK_ENV]: "/tmp/a.lock" }, home),
		).toBe("/tmp/b.lock");
	});

	test("an empty env value falls back to the default", () => {
		expect(resolveLockPath(undefined, { [LOCK_ENV]: "" }, home)).toBe(
			join(home, ".cache", "lapdog.lock"),
		);
	});

	test("expands a leading ~", () => {
		expect(resolveLockPath("~/locks/ci.lock", {}, home)).toBe(
			join(home, "locks", "ci.lock"),
		);
		expect(resolveLockPath("~", {}, home)).toBe(home);
		expect(resolveLockPath("/tmp/~literal", {}, home)).toBe("/tmp/~literal");
	});
});
