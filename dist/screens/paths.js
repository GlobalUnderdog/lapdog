export function touchesUi(changedFiles, watch) {
    return changedFiles.some((file) => watch.length === 0 ||
        watch.some((path) => path.endsWith("/") ? file.startsWith(path) : file === path));
}
