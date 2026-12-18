import { join } from "node:path";
export async function publishReport(repo, report, github) {
    const { results, outDir } = report;
    const imagePath = (file) => join(outDir, file);
    const files = results.flatMap(({ images }) => images.map(({ file }) => imagePath(file)));
    const urls = await github.uploadPngAttachments(repo, files);
    for (const story of results) {
        for (const image of story.images) {
            const url = urls.get(imagePath(image.file));
            if (!url)
                throw new Error(`Missing GitHub attachment for ${image.file}`);
            image.githubUrl = url;
        }
    }
}
