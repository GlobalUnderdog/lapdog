import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";

const migrationsFolder = fileURLToPath(
	new URL("../../../drizzle/", import.meta.url),
);

export async function openDatabase(dir: string) {
	await mkdir(dir, { recursive: true });
	const client = createClient({
		url: pathToFileURL(join(dir, "lapdog.db")).href,
		timeout: 5000,
	});
	const db = drizzle(client);
	try {
		await client.execute("PRAGMA busy_timeout=5000");
		await client.execute("PRAGMA journal_mode=WAL");
		await client.execute("PRAGMA foreign_keys=ON");
		try {
			await migrate(db, { migrationsFolder });
		} catch (error) {
			// Another worktree can finish the same migration after Drizzle reads the journal.
			if (!String(error).includes("already exists")) throw error;
			await migrate(db, { migrationsFolder });
		}
		return db;
	} catch (error) {
		client.close();
		throw error;
	}
}
