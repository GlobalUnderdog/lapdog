import type { Attachment } from "./attachment.js";
import type { CheckOutcome } from "./outcomes.js";
import type { RunRecord } from "./run-record.js";

export type StoredRun = {
	id: string;
	name: string;
	record: RunRecord;
	hasLog: boolean;
};

export type CheckRecord = {
	name: string;
	outcome: CheckOutcome;
};

export type StoredCheck = CheckRecord & {
	createdAt?: string;
	uploader?: string;
};

export type StoredNotRun = {
	job: string;
	reason: string;
};

export type ScreenStoryImage = {
	githubUrl?: string;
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

export type StoredScreens = {
	url?: string;
	baseSha: string;
	headSha: string;
	note?: string;
	storybookConfig?: string;
	results: ScreenStory[];
	outDir?: string;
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
	uploadError?: string;
	id: string;
	url?: string;
};

export type WriteChecksInput = {
	sha: string;
	repo?: string;
	branch?: string;
	checks: CheckRecord[];
	logs: Array<{ name: string; log?: string }>;
	notRun?: {
		workflowFile: string;
		entries: StoredNotRun[];
	};
	noUpload?: boolean;
};

export type WriteChecksResult = {
	uploadError?: string;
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

	readCommit(commit: string): Promise<CommitRecords>;
}
