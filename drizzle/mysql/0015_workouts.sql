CREATE TABLE `bodytrace_workout_exercise` (
	`id` varchar(36) NOT NULL,
	`user_id` varchar(255) NOT NULL,
	`name` varchar(100) NOT NULL,
	`note` varchar(255),
	`status` varchar(16) NOT NULL DEFAULT 'active',
	`sort_order` int NOT NULL DEFAULT 0,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bodytrace_workout_exercise_id` PRIMARY KEY(`id`),
	CONSTRAINT `workout_exercise_status_valid` CHECK(`bodytrace_workout_exercise`.`status` IN ('active', 'archived'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `bodytrace_workout_exercise_create_request` (
	`user_id` varchar(255) NOT NULL,
	`request_id` varchar(36) NOT NULL,
	`payload_hash` varchar(64) NOT NULL,
	`exercise_id` varchar(36),
	CONSTRAINT `bodytrace_workout_exercise_create_request_user_id_request_id_pk` PRIMARY KEY(`user_id`,`request_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `bodytrace_workout_log` (
	`id` varchar(36) NOT NULL,
	`user_id` varchar(255) NOT NULL,
	`exercise_id` varchar(36),
	`date` date NOT NULL,
	`time_zone` varchar(64) NOT NULL,
	`exercise_name` varchar(100) NOT NULL,
	`sets` json NOT NULL,
	`set_count` int NOT NULL,
	`total_reps` int NOT NULL,
	`max_weight_kg` decimal(7,2) NOT NULL,
	`total_volume_kg` decimal(12,2) NOT NULL,
	`note` varchar(300),
	`request_id` varchar(36) NOT NULL,
	`version` int NOT NULL DEFAULT 1,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`deleted_at` datetime(3),
	CONSTRAINT `bodytrace_workout_log_id` PRIMARY KEY(`id`),
	CONSTRAINT `workout_log_user_request_unique` UNIQUE(`user_id`,`request_id`),
	CONSTRAINT `workout_log_values_valid` CHECK(
        `bodytrace_workout_log`.`set_count` >= 1 AND `bodytrace_workout_log`.`set_count` <= 30
        AND `bodytrace_workout_log`.`total_reps` >= 1
        AND `bodytrace_workout_log`.`max_weight_kg` > 0 AND `bodytrace_workout_log`.`max_weight_kg` <= 1000
        AND `bodytrace_workout_log`.`total_volume_kg` > 0
        AND `bodytrace_workout_log`.`version` > 0
        AND JSON_TYPE(`bodytrace_workout_log`.`sets`) = 'ARRAY'
        AND JSON_LENGTH(`bodytrace_workout_log`.`sets`) >= 1
        AND JSON_LENGTH(`bodytrace_workout_log`.`sets`) <= 30
      )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
ALTER TABLE `bodytrace_workout_exercise` ADD CONSTRAINT `bodytrace_workout_exercise_user_id_bodytrace_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bodytrace_workout_exercise_create_request` ADD CONSTRAINT `workout_exercise_req_user_fk` FOREIGN KEY (`user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bodytrace_workout_exercise_create_request` ADD CONSTRAINT `workout_exercise_req_exercise_fk` FOREIGN KEY (`exercise_id`) REFERENCES `bodytrace_workout_exercise`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bodytrace_workout_log` ADD CONSTRAINT `bodytrace_workout_log_user_id_bodytrace_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bodytrace_workout_log` ADD CONSTRAINT `workout_log_exercise_fk` FOREIGN KEY (`exercise_id`) REFERENCES `bodytrace_workout_exercise`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `workout_exercise_user_idx` ON `bodytrace_workout_exercise` (`user_id`,`status`,`sort_order`);--> statement-breakpoint
CREATE INDEX `workout_log_user_date_idx` ON `bodytrace_workout_log` (`user_id`,`date`);--> statement-breakpoint
CREATE INDEX `workout_log_user_exercise_date_idx` ON `bodytrace_workout_log` (`user_id`,`exercise_id`,`date`);