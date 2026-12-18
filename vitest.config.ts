import { defineConfig } from "vitest/config";

// e2e tests spawn many CLI processes; 5s is too tight on slow runners.
export default defineConfig({
	test: {
		testTimeout: 30000,
	},
});
