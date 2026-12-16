import type { Attachment } from "./attachment.js";
import type { LatestStatus, StatusPost } from "./status.js";
export interface Ports {
	now(): Date;
}

export interface RecordStore {
	latest(
		commit: string,
		name: string,
	): { id: string; record: unknown } | undefined;
	forCommit(commit: string): Array<{ id: string; record: unknown }>;
	write(record: unknown, files: Attachment[]): string;
}

export interface RunUploadInput {
	localId: string;
	record: unknown;
	log?: Uint8Array;
	noUpload?: boolean;
}

export interface RunPorts extends Ports {
	root: string;
	cwd: string;
	signal: AbortSignal;
	store: RecordStore;
	log(message: string): void;
	postStatus(post: StatusPost, commit: string): Promise<void>;
	upload?(input: RunUploadInput): Promise<void>;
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
