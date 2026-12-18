PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_command_run` (
	`id` text PRIMARY KEY NOT NULL,
	`sha` text NOT NULL,
	`name` text NOT NULL,
	`argv` text NOT NULL,
	`cwd` text NOT NULL,
	`outcome` text NOT NULL,
	`exit_code` integer,
	`duration_ms` integer NOT NULL,
	`started_at` integer NOT NULL,
	`log_artifact_id` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`branch` text,
	FOREIGN KEY (`log_artifact_id`) REFERENCES `artifact`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
INSERT INTO `__new_command_run`("id", "sha", "name", "argv", "cwd", "outcome", "exit_code", "duration_ms", "started_at", "log_artifact_id", "created_at", "branch") SELECT "id", "sha", "name", "argv", "cwd", coalesce("outcome", CASE WHEN "state" = 'success' THEN 'passed' ELSE 'failed' END), "exit_code", coalesce("duration_ms", 0), "started_at", "log_artifact_id", "created_at", "branch" FROM `command_run`;--> statement-breakpoint
DROP TABLE `command_run`;--> statement-breakpoint
ALTER TABLE `__new_command_run` RENAME TO `command_run`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `command_run_sha_name_idx` ON `command_run` (`sha`,`name`,`started_at`);--> statement-breakpoint
CREATE TABLE `__new_check_result` (
	`run_id` text NOT NULL,
	`name` text NOT NULL,
	`outcome` text NOT NULL,
	`log_artifact_id` text,
	PRIMARY KEY(`run_id`, `name`),
	FOREIGN KEY (`run_id`) REFERENCES `check_run`(`id`) ON DELETE cascade,
	FOREIGN KEY (`log_artifact_id`) REFERENCES `artifact`(`id`) ON DELETE set null
);--> statement-breakpoint
WITH legacy AS (
	SELECT *, CASE WHEN instr(description, ' in ') > 0
		THEN max(0, CAST(substr(description, instr(description, ' in ') + 4) AS INTEGER) * 1000)
		ELSE 0 END AS duration_ms
	FROM `check_result`
)
INSERT INTO `__new_check_result` (`run_id`, `name`, `outcome`, `log_artifact_id`)
SELECT run_id, name, CASE
	WHEN state = 'success' AND description = 'no matching changes'
		THEN json_object('status', 'path-skipped')
	WHEN state = 'success' THEN json_object('status', 'passed', 'durationMs', duration_ms)
	WHEN state = 'failure' AND description LIKE 'not run; depends on _%'
		THEN json_object('status', 'blocked', 'blockedOn',
			json('[' || replace(json_quote(substr(description, length('not run; depends on ') + 1)), ', ', '","') || ']'))
	WHEN description LIKE 'failed in % (timeout)' OR description LIKE 'timed out in %'
		THEN json_object('status', 'timed-out', 'durationMs', duration_ms,
			'incomplete', json(CASE WHEN state = 'error' THEN 'true' ELSE 'false' END))
	WHEN state = 'failure' AND description LIKE 'failed%'
		THEN json_object('status', 'failed', 'durationMs', duration_ms, 'exitCode',
			CASE WHEN instr(description, '(exit ') > 0
				THEN CAST(substr(description, instr(description, '(exit ') + 6) AS INTEGER) END)
	ELSE json_object('status', 'error', 'durationMs', duration_ms, 'reason', description)
END, log_artifact_id FROM legacy;--> statement-breakpoint
DROP TABLE `check_result`;--> statement-breakpoint
ALTER TABLE `__new_check_result` RENAME TO `check_result`;
