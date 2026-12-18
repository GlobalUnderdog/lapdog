export function elapsedSince(timestamp, now) {
    if (!timestamp)
        return;
    const seconds = Math.max(0, Math.floor((now.getTime() - Date.parse(timestamp)) / 1000));
    if (!Number.isFinite(seconds))
        return;
    if (seconds >= 86400)
        return `${Math.floor(seconds / 86400)}d ago`;
    if (seconds >= 3600)
        return `${Math.floor(seconds / 3600)}h ago`;
    if (seconds >= 60)
        return `${Math.floor(seconds / 60)}m ago`;
    return `${seconds}s ago`;
}
