import type { Attachment } from "./attachment.js";
import type { LatestStatus, StatusPost } from "./status.js";
import type { Store } from "./store.js";

export interface Ports {
	now(): Date;
}

export interface RunPorts extends Ports {
	root: string;
	cwd: string;
	signal: AbortSignal;
	store: Store;
	log(message: string): void;
	postStatus(post: StatusPost, commit: string): Promise<void>;
	repo(): Promise<string>;
	commit(ref: string): Promise<string>;
	statuses(commit: string): Promise<ReadonlyMap<string, LatestStatus>>;
	status(root: string): Promise<string>;
	execute(
		argv: string[],
		cwd: string,
		root: string,
		timeout?: number,
	): Promise<{ exitCode: number | null; files: Attachment[] }>;
	temporary(prefix: string): { path: string; remove(): void };
	add(repo: string, dir: string, commit: string): Promise<string>;
	remove(repo: string, dir: string): Promise<string>;
}
