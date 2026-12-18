import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { MAX_RECORD_BYTES } from "../core/attachment.js";
import { MAX_LOG_BYTES } from "../core/records.js";
const types = {
    ".log": "text/plain",
    ".txt": "text/plain",
    ".html": "text/html",
    ".json": "application/json",
    ".csv": "text/csv",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".pdf": "application/pdf",
    ".zip": "application/zip",
};
export function collect(dir, initial = []) {
    const files = [];
    let remaining = MAX_RECORD_BYTES;
    const seen = new Set();
    function add(name, size, read, mediaType) {
        const ext = extname(name).toLowerCase();
        if (seen.has(name)) {
            console.warn(`warning: skipping duplicate attachment ${name}`);
            return;
        }
        seen.add(name);
        if (size > remaining || (ext === ".log" && size > MAX_LOG_BYTES)) {
            console.warn(`warning: skipping attachment ${name} (size limit exceeded)`);
            return;
        }
        const bytes = read();
        remaining -= bytes.length;
        files.push({
            name,
            bytes,
            mediaType: mediaType ?? types[ext] ?? "application/octet-stream",
        });
    }
    for (const file of initial)
        add(file.name, file.bytes.length, () => file.bytes, file.mediaType);
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile())
            continue;
        const path = join(dir, entry.name);
        add(entry.name, statSync(path).size, () => readFileSync(path));
    }
    return files;
}
