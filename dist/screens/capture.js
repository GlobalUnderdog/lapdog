import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import sirv from "sirv";
import { z } from "zod";
const CAPTURE_PAGES = 4;
const storySchema = z.object({
    id: z.string().regex(/^[a-z0-9_-]+$/),
    title: z.string(),
    name: z.string(),
});
const indexSchema = z.object({
    entries: z.record(z.string(), z.object({ type: z.string() }).passthrough()),
});
export const manifestSchema = z.array(storySchema);
export async function buildStorybook(repo, dir, sha, options, log, ports) {
    await mkdir(dir, { recursive: true });
    const hasWorktree = await readFile(join(dir, ".git"), "utf8").catch(() => "");
    if (hasWorktree) {
        await ports.git.checkoutDetached(dir, sha);
    }
    else {
        await ports.git.addDetachedWorktree(repo, dir, sha);
    }
    ports.signal.throwIfAborted();
    const output = join(dir, options.output);
    const buildMarker = join(output, ".lapdog-screens-sha");
    if ((await readFile(buildMarker, "utf8").catch(() => "")) === sha) {
        return output;
    }
    if (options.installCommand) {
        log("installing dependencies");
        await ports.runStorybookCommand(options.installCommand, dir);
    }
    log("building Storybook");
    await ports.runStorybookCommand(options.buildCommand, dir);
    await readFile(join(output, "index.json"));
    await writeFile(buildMarker, sha);
    return output;
}
export async function captureStories(browser, build, outDir, selector) {
    const index = indexSchema.parse(JSON.parse(await readFile(join(build, "index.json"), "utf8")));
    const stories = manifestSchema.parse(Object.values(index.entries).filter((entry) => entry.type === "story"));
    const serve = sirv(build);
    const server = createServer((request, response) => serve(request, response));
    try {
        const port = await new Promise((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => {
                const address = server.address();
                if (address && typeof address === "object")
                    resolve(address.port);
                else
                    reject(new Error("Storybook server has no listening port"));
            });
        });
        const origin = `http://127.0.0.1:${port}`;
        const context = await browser.newContext({
            viewport: { width: 1280, height: 800 },
            reducedMotion: "reduce",
        });
        try {
            await context.route((url) => url.origin !== origin, (route) => route.abort());
            await mkdir(outDir, { recursive: true });
            // Pages share one queue; a few in parallel cut capture time by more than half.
            const queue = [...stories];
            await Promise.all(Array.from({ length: CAPTURE_PAGES }, async () => {
                const page = await context.newPage();
                for (let story = queue.shift(); story; story = queue.shift()) {
                    const { id } = story;
                    await page.goto(`${origin}/iframe.html?id=${id}&viewMode=story`);
                    const canvas = page.locator(selector);
                    await canvas.waitFor({ timeout: 15_000 });
                    await canvas.evaluate(async (element) => {
                        await document.fonts.ready;
                        await Promise.all(Array.from(element.querySelectorAll("img"), (image) => image.decode()));
                    });
                    await canvas.screenshot({
                        path: join(outDir, `${id}.png`),
                        animations: "disabled",
                        timeout: 15_000,
                    });
                }
            }));
            await writeFile(join(outDir, "manifest.json"), JSON.stringify(stories));
            return stories;
        }
        finally {
            await context.close();
        }
    }
    finally {
        server.close();
    }
}
/** Detect local font or rendering changes that invalidate cached screenshots. */
export async function renderSentinel(browser) {
    const page = await browser.newPage({ viewport: { width: 450, height: 100 } });
    try {
        await page.setContent('<body style="font: 24px system-ui">Visual Diff — Ünïcødé 123 <code>OAuth</code></body>');
        return await page.screenshot();
    }
    finally {
        await page.close();
    }
}
