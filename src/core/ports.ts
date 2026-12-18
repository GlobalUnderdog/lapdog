import type { Attachment } from "./attachment.js";
import type { StatusPost } from "./status.js";
import type { Store } from "./store.js";

export type GitHubRepo = { owner: string; name: string };

export type RepoContext = {
	root: string;
	repo?: GitHubRepo;
	branch: string;
	defaultBranch?: string;
	head: string;
};

export interface RunPorts {
	now(): Date;
	root: string;
	cwd: string;
	head: string;
	signal: AbortSignal;
	store: Store;
	log(message: string): void;
	postStatus(post: StatusPost, commit: string): Promise<void>;
	repo(): Promise<string>;
	requirePushed(commit: string): Promise<void>;
	commit(ref: string): Promise<string>;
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
