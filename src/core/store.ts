import type { Attachment } from "./attachment.js";
import type { RunRecord } from "./run-record.js";
import type { StatusPost } from "./status.js";

export type StoredRun = {
	id: string;
	name: string;
	record: RunRecord;
	post: StatusPost;
	hasLog: boolean;
};

export type StoredCheck = {
	name: string;
	post: StatusPost;
};

export type StoredNotRun = {
	job: string;
	reason: string;
};

export type ScreenStoryImage = {
	label: string;
	file: string;
};

export type ScreenStory = {
	id: string;
	title: string;
	name: string;
	status: "Changed" | "Added" | "Removed";
	images: ScreenStoryImage[];
};

export type ScreenAttachments = {
	urls: Record<string, string>;
	cloudUrl?: string;
	storybookConfig?: string;
};

export type StoredScreens = {
	baseSha: string;
	headSha: string;
	note?: string;
	storybookConfig?: string;
	results: ScreenStory[];
	outDir?: string;
	attachments?: ScreenAttachments;
};

export type CommitRecords = {
	checks: StoredCheck[];
	notRun: StoredNotRun[];
	runs: StoredRun[];
	screens?: StoredScreens;
};

export type WriteRunInput = {
	record: RunRecord;
	files: Attachment[];
	localId?: string;
	repo?: string;
	branch?: string;
	noUpload?: boolean;
};

export type WriteRunResult = {
	id: string;
	url?: string;
};

export type WriteChecksInput = {
	sha: string;
	repo?: string;
	branch?: string;
	posts: StatusPost[];
	logs: Array<{ name: string; log?: string }>;
	notRun?: {
		workflowFile: string;
		entries: StoredNotRun[];
	};
	noUpload?: boolean;
};

export type WriteChecksResult = {
	id?: string;
	url?: string;
};

export type WriteScreensInput = {
	repo?: string;
	branch?: string;
	baseSha: string;
	headSha: string;
	note?: string;
	storybookConfig?: string;
	results: ScreenStory[];
	outDir: string;
	noUpload?: boolean;
};

export type WriteScreensResult = {
	id?: string;
	url?: string;
};

export interface Store {
	latestRun(
		commit: string,
		name: string,
	): Promise<{ id: string; record: RunRecord } | undefined>;
	listRuns(commit: string): Promise<StoredRun[]>;
	readRunLog(commit: string, id: string): Promise<string | undefined>;
	writeRun(input: WriteRunInput): Promise<WriteRunResult>;

	listChecks(
		commit: string,
	): Promise<{ checks: StoredCheck[]; notRun: StoredNotRun[] }>;
	readCheckLog(commit: string, name: string): Promise<string | undefined>;
	writeChecks(input: WriteChecksInput): Promise<WriteChecksResult>;

	readScreens(commit: string): Promise<StoredScreens | undefined>;
	writeScreens(input: WriteScreensInput): Promise<WriteScreensResult>;
	writeScreenAttachments?(
		commit: string,
		attachments: ScreenAttachments,
	): Promise<void>;

	readCommit(commit: string): Promise<CommitRecords>;
}
