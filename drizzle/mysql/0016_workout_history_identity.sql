ALTER TABLE `bodytrace_workout_log` ADD `series_id` varchar(36);--> statement-breakpoint
ALTER TABLE `bodytrace_workout_log` ADD `create_payload_hash` varchar(64);--> statement-breakpoint
UPDATE `bodytrace_workout_log` SET `series_id` = `exercise_id` WHERE `exercise_id` IS NOT NULL;--> statement-breakpoint
CREATE INDEX `workout_log_user_series_date_idx` ON `bodytrace_workout_log` (`user_id`,`series_id`,`date`);
