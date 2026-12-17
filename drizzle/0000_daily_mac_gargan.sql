CREATE TABLE `artifact` (
	`id` text PRIMARY KEY NOT NULL,
	`pathname` text NOT NULL,
	`content_type` text NOT NULL,
	`size_bytes` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `artifact_pathname_unique` ON `artifact` (`pathname`);--> statement-breakpoint
CREATE TABLE `check_result` (
	`run_id` text NOT NULL,
	`name` text NOT NULL,
	`state` text NOT NULL,
	`description` text NOT NULL,
	`log_artifact_id` text,
	PRIMARY KEY(`run_id`, `name`),
	FOREIGN KEY (`run_id`) REFERENCES `check_run`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`log_artifact_id`) REFERENCES `artifact`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `check_run` (
	`id` text PRIMARY KEY NOT NULL,
	`sha` text NOT NULL,
	`not_run` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`branch` text
);
--> statement-breakpoint
CREATE INDEX `check_run_sha_idx` ON `check_run` (`sha`,`created_at`);--> statement-breakpoint
CREATE TABLE `command_run` (
	`id` text PRIMARY KEY NOT NULL,
	`sha` text NOT NULL,
	`name` text NOT NULL,
	`argv` text NOT NULL,
	`cwd` text NOT NULL,
	`state` text NOT NULL,
	`description` text NOT NULL,
	`outcome` text,
	`exit_code` integer,
	`duration_ms` integer,
	`started_at` integer NOT NULL,
	`log_artifact_id` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`branch` text,
	FOREIGN KEY (`log_artifact_id`) REFERENCES `artifact`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `command_run_sha_name_idx` ON `command_run` (`sha`,`name`,`started_at`);--> statement-breakpoint
CREATE TABLE `screen_run` (
	`id` text PRIMARY KEY NOT NULL,
	`note` text,
	`storybook_config` text,
	`base_sha` text NOT NULL,
	`head_sha` text NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`branch` text
);
--> statement-breakpoint
CREATE INDEX `screen_run_head_idx` ON `screen_run` (`head_sha`,`created_at`);--> statement-breakpoint
CREATE TABLE `screen_story` (
	`screen_run_id` text NOT NULL,
	`story_id` text NOT NULL,
	`title` text NOT NULL,
	`name` text NOT NULL,
	`status` text NOT NULL,
	`before_artifact_id` text,
	`after_artifact_id` text,
	`diff_artifact_id` text,
	PRIMARY KEY(`screen_run_id`, `story_id`),
	FOREIGN KEY (`screen_run_id`) REFERENCES `screen_run`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`before_artifact_id`) REFERENCES `artifact`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`after_artifact_id`) REFERENCES `artifact`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`diff_artifact_id`) REFERENCES `artifact`(`id`) ON UPDATE no action ON DELETE set null
);
