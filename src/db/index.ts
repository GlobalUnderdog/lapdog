import { sql } from "drizzle-orm";
import { type AnySQLiteColumn, integer, text } from "drizzle-orm/sqlite-core";

const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });
const now = sql`(cast(unixepoch('subsec') * 1000 as integer))`;
const statusStates = ["success", "failure", "error", "pending"] as const;

export const artifactColumns = () => ({
	id: text("id").primaryKey(),
	pathname: text("pathname").notNull().unique(),
	contentType: text("content_type").notNull(),
	sizeBytes: integer("size_bytes"),
	githubUrl: text("github_url"),
	createdAt: timestamp("created_at").notNull().default(now),
});
export const checkRunColumns = () => ({
	id: text("id").primaryKey(),
	sha: text("sha").notNull(),
	notRun: text("not_run", { mode: "json" }).$type<{
		workflowFile: string;
		entries: Array<{ job: string; reason: string }>;
	}>(),
	createdAt: timestamp("created_at").notNull().default(now),
});
export const checkResultColumns = (refs: {
	artifact: () => AnySQLiteColumn;
	checkRun: () => AnySQLiteColumn;
}) => ({
	runId: text("run_id")
		.notNull()
		.references(refs.checkRun, { onDelete: "cascade" }),
	name: text("name").notNull(),
	state: text("state", { enum: statusStates }).notNull(),
	description: text("description").notNull(),
	logArtifactId: text("log_artifact_id").references(refs.artifact, {
		onDelete: "set null",
	}),
});
export const screenRunColumns = () => ({
	id: text("id").primaryKey(),
	note: text("note"),
	storybookConfig: text("storybook_config"),
	baseSha: text("base_sha").notNull(),
	headSha: text("head_sha").notNull(),
	createdAt: timestamp("created_at").notNull().default(now),
});
export const screenStoryColumns = (refs: {
	artifact: () => AnySQLiteColumn;
	screenRun: () => AnySQLiteColumn;
}) => ({
	screenRunId: text("screen_run_id")
		.notNull()
		.references(refs.screenRun, { onDelete: "cascade" }),
	storyId: text("story_id").notNull(),
	title: text("title").notNull(),
	name: text("name").notNull(),
	status: text("status", { enum: ["changed", "added", "removed"] }).notNull(),
	beforeArtifactId: text("before_artifact_id").references(refs.artifact, {
		onDelete: "set null",
	}),
	afterArtifactId: text("after_artifact_id").references(refs.artifact, {
		onDelete: "set null",
	}),
	diffArtifactId: text("diff_artifact_id").references(refs.artifact, {
		onDelete: "set null",
	}),
});
export const commandRunColumns = (refs: {
	artifact: () => AnySQLiteColumn;
}) => ({
	id: text("id").primaryKey(),
	sha: text("sha").notNull(),
	name: text("name").notNull(),
	argv: text("argv", { mode: "json" }).$type<string[]>().notNull(),
	cwd: text("cwd").notNull(),
	state: text("state", { enum: statusStates }).notNull(),
	description: text("description").notNull(),
	outcome: text("outcome", {
		enum: ["passed", "failed", "timed-out"],
	}),
	exitCode: integer("exit_code"),
	durationMs: integer("duration_ms"),
	startedAt: timestamp("started_at").notNull(),
	logArtifactId: text("log_artifact_id").references(refs.artifact, {
		onDelete: "set null",
	}),
	createdAt: timestamp("created_at").notNull().default(now),
});
