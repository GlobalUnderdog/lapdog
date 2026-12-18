import { defineConfig } from "drizzle-kit";
export default defineConfig({
	dialect: "sqlite",
	schema: "./src/lib/local-db/schema.ts",
	out: "./drizzle",
});
