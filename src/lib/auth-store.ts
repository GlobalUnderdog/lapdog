import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { z } from "zod";

export const DEFAULT_API_URL = "https://app.lapdog.globalunderdog.com";

const credentialSchema = z.object({
	accessToken: z.string().min(1),
	savedAt: z.string(),
});

const authStoreSchema = z.object({
	credentials: z.record(z.string(), credentialSchema).default({}),
});

export type AuthStore = z.infer<typeof authStoreSchema>;

export function normalizeApiUrl(rawUrl: string): string {
	return rawUrl.trim().replace(/\/+$/, "");
}

export function resolveApiUrl(
	flagUrl?: string,
	env: NodeJS.ProcessEnv = process.env,
): string {
	const raw = flagUrl || env.LAPDOG_API_URL || DEFAULT_API_URL;
	return normalizeApiUrl(raw);
}

export function getAuthFilePath(env: NodeJS.ProcessEnv = process.env): string {
	const configHome = env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
	return path.join(configHome, "lapdog", "auth.json");
}

export async function readAuthStore(
	filePath: string = getAuthFilePath(),
): Promise<AuthStore> {
	try {
		const raw = await readFile(filePath, "utf8");
		const parsed = authStoreSchema.safeParse(JSON.parse(raw));
		if (!parsed.success) return { credentials: {} };
		return parsed.data;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return { credentials: {} };
		}
		throw error;
	}
}

export async function saveToken(
	apiUrl: string,
	accessToken: string,
	filePath: string = getAuthFilePath(),
): Promise<void> {
	const key = normalizeApiUrl(apiUrl);
	const store = await readAuthStore(filePath);
	store.credentials[key] = {
		accessToken,
		savedAt: new Date().toISOString(),
	};

	const dir = path.dirname(filePath);
	await mkdir(dir, { recursive: true, mode: 0o700 });
	await writeFile(filePath, `${JSON.stringify(store, null, "\t")}\n`, {
		encoding: "utf8",
		mode: 0o600,
	});
	await chmod(filePath, 0o600);
}

export async function resolveToken(
	apiUrl: string,
	env: NodeJS.ProcessEnv = process.env,
	filePath: string = getAuthFilePath(),
): Promise<{ token: string; source: "env" | "store" } | null> {
	const envToken = env.LAPDOG_TOKEN?.trim();
	if (envToken) {
		return { token: envToken, source: "env" };
	}

	const key = normalizeApiUrl(apiUrl);
	const store = await readAuthStore(filePath);
	const entry = store.credentials[key];
	if (!entry) return null;
	return { token: entry.accessToken, source: "store" };
}
