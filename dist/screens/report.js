function capitalize(value) {
    return value.charAt(0).toUpperCase() + value.slice(1);
}
function variantAlt(variant) {
    return variant === "diff"
        ? "Changes highlighted in green"
        : capitalize(variant);
}
export function buildReport(base, head, results, url, note, cloudUrl) {
    const sections = results.map(({ title, name, status, images }) => {
        const label = name ? `${title} — ${name}` : title;
        const heading = `### ${label} (${capitalize(status)})`;
        const [first, second, overlay] = images.map(({ file, variant }) => {
            const src = url(file);
            return `[![${variantAlt(variant)}](${src})](${src})`;
        });
        if (!overlay)
            return `${heading}\n\n${first}`;
        return [
            heading,
            overlay,
            ["<details>", "<summary>Compare before and after</summary>"].join("\n"),
            ["| Before | After |", "| --- | --- |", `| ${first} | ${second} |`].join("\n"),
            "</details>",
        ].join("\n\n");
    });
    return [
        "## Visual Diff",
        `\`${base.slice(0, 7)}\` → \`${head.slice(0, 7)}\`` +
            (cloudUrl ? ` · [Interactive compare view](${cloudUrl})` : ""),
        note,
        ...(sections.length > 0
            ? sections
            : note
                ? []
                : ["No story screenshots changed."]),
    ]
        .filter(Boolean)
        .join("\n\n");
}
