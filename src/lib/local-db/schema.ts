import { index, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import {
	artifactColumns,
	checkResultColumns,
	checkRunColumns,
	commandRunColumns,
	screenRunColumns,
	screenStoryColumns,
} from "../../db/index.js";

export const artifact = sqliteTable("artifact", artifactColumns());
export const checkRun = sqliteTable(
	"check_run",
	{ ...checkRunColumns(), branch: text("branch") },
	(t) => [index("check_run_sha_idx").on(t.sha, t.createdAt)],
);
export const checkResult = sqliteTable(
	"check_result",
	checkResultColumns({
		checkRun: () => checkRun.id,
		artifact: () => artifact.id,
	}),
	(t) => [primaryKey({ columns: [t.runId, t.name] })],
);
export const commandRun = sqliteTable(
	"command_run",
	{
		...commandRunColumns({ artifact: () => artifact.id }),
		branch: text("branch"),
	},
	(t) => [index("command_run_sha_name_idx").on(t.sha, t.name, t.startedAt)],
);
export const screenRun = sqliteTable(
	"screen_run",
	{ ...screenRunColumns(), branch: text("branch") },
	(t) => [index("screen_run_head_idx").on(t.headSha, t.createdAt)],
);
export const screenStory = sqliteTable(
	"screen_story",
	screenStoryColumns({
		screenRun: () => screenRun.id,
		artifact: () => artifact.id,
	}),
	(t) => [primaryKey({ columns: [t.screenRunId, t.storyId] })],
);
