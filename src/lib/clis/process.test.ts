import { expect, test } from "vitest";
import { spawnTracked } from "./process.js";

test("a timeout stops only its own process group", async () => {
	const other = spawnTracked({
		argv: [process.execPath, "-e", "process.stdin.pipe(process.stdout)"],
		input: "pipe",
		captureLimit: 3,
	});
	try {
		const stopped = await spawnTracked({
			argv: [process.execPath, "-e", "setInterval(() => {}, 1000)"],
			timeout: 100,
		}).result;
		expect(stopped.timedOut).toBe(true);
		expect(stopped.code).toBeNull();
		other.child.stdin?.end("lapdog");

		const completed = await other.result;
		expect(completed.code).toBe(0);
		expect(completed.output.toString()).toBe("lap");
	} finally {
		other.kill();
	}
});
