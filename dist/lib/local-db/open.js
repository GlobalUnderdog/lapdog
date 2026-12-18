import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";
const migrationsFolder = fileURLToPath(new URL("../../../drizzle/", import.meta.url));
export async function openDatabase(dir) {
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
        }
        catch (error) {
            // Another worktree can finish the same migration after Drizzle reads the journal.
            if (!/already exists|duplicate column name/.test(String(error)))
                throw error;
            await migrate(db, { migrationsFolder });
        }
        // All worktrees share this database, but each can install its own lapdog.
        // Drizzle silently skips a database migrated by a newer version.
        const known = readMigrationFiles({ migrationsFolder }).at(-1)?.folderMillis;
        const { rows } = await client.execute("SELECT max(created_at) FROM __drizzle_migrations");
        if (Number(rows[0][0]) > (known ?? 0))
            throw new Error(`${join(dir, "lapdog.db")} was migrated by a newer lapdog. Upgrade lapdog in this worktree.`);
        return db;
    }
    catch (error) {
        client.close();
        throw error;
    }
}
