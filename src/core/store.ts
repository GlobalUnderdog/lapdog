import type { Attachment } from "./attachment.js";
import type {
	CheckRecord,
	RunRecord,
	ScreenStatus,
	StoredNotRun,
	Variant,
} from "./records.js";

export type StoredRun = {
	id: string;
	name: string;
	record: RunRecord;
	hasLog: boolean;
};

export type StoredCheck = CheckRecord & {
	createdAt?: string;
	uploader?: string;
};

export type ScreenStoryImage = {
	githubUrl?: string;
	variant: Variant;
	file: string;
};

export type ScreenStory = {
	id: string;
	title: string;
	name: string;
	status: ScreenStatus;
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

export type LogTarget =
	| { kind: "check"; commit: string; name: string }
	| { kind: "run"; commit: string; id: string };

export type StoredLog = {
	content: string;
	localPath?: string;
};

export type CloudErrorCode =
	| "not_authenticated"
	| "missing_origin"
	| "missing_app"
	| "unauthenticated"
	| "upload_failed"
	| "partial_upload";

export class CloudStoreError extends Error {
	readonly code: CloudErrorCode;
	readonly recordId?: string;
	readonly recordUrl?: string;
	readonly missing?: string[];
	readonly localLocation?: string;

	constructor(
		code: CloudErrorCode,
		message: string,
		options?: {
			recordId?: string;
			recordUrl?: string;
			missing?: string[];
			localLocation?: string;
		},
	) {
		super(message);
		this.name = "CloudStoreError";
		this.code = code;
		this.recordId = options?.recordId;
		this.recordUrl = options?.recordUrl;
		this.missing = options?.missing;
		this.localLocation = options?.localLocation;
	}
}

export type WriteRunInput = {
	record: RunRecord;
	files: Attachment[];
	localId?: string;
	localPath?: string;
	repo?: string;
	branch?: string;
	noUpload?: boolean;
};

export type WriteRunResult = {
	uploadError?: string;
	id: string;
	url?: string;
	localPath?: string;
};

export type WriteChecksInput = {
	sha: string;
	repo?: string;
	branch?: string;
	checks: CheckRecord[];
	logs: Array<{ name: string; log?: string }>;
	localPaths?: ReadonlyMap<string, string>;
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
	localPaths?: ReadonlyMap<string, string>;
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
	uploadError?: string;
	id?: string;
	url?: string;
};

export interface Store {
	latestRun(
		commit: string,
		name: string,
	): Promise<{ id: string; record: RunRecord } | undefined>;
	listRuns(commit: string): Promise<StoredRun[]>;
	writeRun(input: WriteRunInput): Promise<WriteRunResult>;

	listChecks(
		commit: string,
	): Promise<{ checks: StoredCheck[]; notRun: StoredNotRun[] }>;
	writeChecks(input: WriteChecksInput): Promise<WriteChecksResult>;

	readScreens(commit: string): Promise<StoredScreens | undefined>;
	writeScreens(input: WriteScreensInput): Promise<WriteScreensResult>;

	readLog(target: LogTarget): Promise<StoredLog | undefined>;
	readCommit(commit: string): Promise<CommitRecords>;
}
