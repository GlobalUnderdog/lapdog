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
export function normalizeApiUrl(rawUrl) {
    return rawUrl.trim().replace(/\/+$/, "");
}
export function resolveApiUrl(flagUrl, env = process.env) {
    const raw = flagUrl || env.LAPDOG_API_URL || DEFAULT_API_URL;
    return normalizeApiUrl(raw);
}
export function getAuthFilePath(env = process.env) {
    const configHome = env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
    return path.join(configHome, "lapdog", "auth.json");
}
export async function readAuthStore(filePath = getAuthFilePath()) {
    try {
        const raw = await readFile(filePath, "utf8");
        const parsed = authStoreSchema.safeParse(JSON.parse(raw));
        if (!parsed.success)
            return { credentials: {} };
        return parsed.data;
    }
    catch (error) {
        if (error.code === "ENOENT") {
            return { credentials: {} };
        }
        throw error;
    }
}
export async function saveToken(apiUrl, accessToken, filePath = getAuthFilePath()) {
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
export async function resolveToken(apiUrl, env = process.env, filePath = getAuthFilePath()) {
    const envToken = env.LAPDOG_TOKEN?.trim();
    if (envToken) {
        return { token: envToken, source: "env" };
    }
    const key = normalizeApiUrl(apiUrl);
    const store = await readAuthStore(filePath);
    const entry = store.credentials[key];
    if (!entry)
        return null;
    return { token: entry.accessToken, source: "store" };
}
