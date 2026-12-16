import type { Attachment } from "./attachment.js";
import type { StatusPost } from "./status.js";
export interface Ports {
	now(): Date;
}

export interface RecordStore {
	read(prefix: string): { id: string; record: unknown };
	write(record: unknown, files: Attachment[]): string;
}

export interface RunPorts extends Ports {
	root: string;
	cwd: string;
	signal: AbortSignal;
	store: RecordStore;
	log(message: string): void;
	postStatus(post: StatusPost, commit: string): Promise<void>;
	repo(): Promise<string>;
	commit(): Promise<string>;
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
