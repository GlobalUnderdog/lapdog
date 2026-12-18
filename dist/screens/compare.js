import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";
function pad(image, width, height) {
    if (image.width === width && image.height === height)
        return image;
    const padded = new PNG({ width, height, fill: true });
    PNG.bitblt(image, padded, 0, 0, image.width, image.height, 0, 0);
    return padded;
}
function highlightChanges(before, after, mask) {
    const green = [83, 255, 139];
    const opacity = 0.25;
    for (let offset = 0; offset < after.data.length; offset += 4) {
        if (!mask.data[offset + 3])
            continue;
        // Keep removed pixels visible when the new story is smaller.
        const source = after.data[offset + 3] ? after.data : before.data;
        for (let channel = 0; channel < 3; channel++) {
            const original = source[offset + channel];
            after.data[offset + channel] = Math.round(original + (green[channel] - original) * opacity);
        }
        after.data[offset + 3] = 255;
    }
}
export async function compareStories(base, head, outDir) {
    const before = new Map(base.manifest.map((story) => [story.id, story]));
    const after = new Map(head.manifest.map((story) => [story.id, story]));
    const ids = [...new Set([...before.keys(), ...after.keys()])].sort();
    const results = [];
    for (const id of ids) {
        const file = `${id}.png`;
        const baseStory = before.get(id);
        const headStory = after.get(id);
        const baseImage = baseStory === undefined
            ? undefined
            : await readFile(join(base.dir, file));
        const headImage = headStory === undefined
            ? undefined
            : await readFile(join(head.dir, file));
        const images = [];
        const save = async (variant, bytes) => {
            const name = `${id}-${variant}.png`;
            await writeFile(join(outDir, name), bytes);
            images.push({ variant, file: name });
        };
        if (baseImage && headImage) {
            if (baseImage.equals(headImage))
                continue;
            const a = PNG.sync.read(baseImage);
            const b = PNG.sync.read(headImage);
            const width = Math.max(a.width, b.width);
            const height = Math.max(a.height, b.height);
            const beforeFrame = pad(a, width, height);
            const afterFrame = pad(b, width, height);
            const mask = new PNG({ width, height, fill: true });
            const changed = pixelmatch(beforeFrame.data, afterFrame.data, mask.data, width, height, { threshold: 0, includeAA: true, diffMask: true });
            if (!changed && a.width === b.width && a.height === b.height)
                continue;
            highlightChanges(beforeFrame, afterFrame, mask);
            await save("before", baseImage);
            await save("after", headImage);
            await save("diff", PNG.sync.write(afterFrame));
        }
        else if (baseImage) {
            await save("before", baseImage);
        }
        else if (headImage) {
            await save("after", headImage);
        }
        results.push({
            id,
            title: (headStory?.title ?? baseStory?.title ?? id).replace(/^Marketing\//, ""),
            name: headStory?.name ?? baseStory?.name ?? "",
            status: baseImage && headImage ? "changed" : baseImage ? "removed" : "added",
            images,
        });
    }
    return results;
}
