CREATE TABLE `bodytrace_period_entry` (
	`user_id` varchar(255) NOT NULL,
	`id` varchar(36) NOT NULL,
	`start_date` date NOT NULL,
	`end_date` date,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bodytrace_period_entry_user_id_id_pk` PRIMARY KEY(`user_id`,`id`),
	CONSTRAINT `period_entry_user_start_unique` UNIQUE(`user_id`,`start_date`),
	CONSTRAINT `period_entry_dates_valid` CHECK(`bodytrace_period_entry`.`end_date` IS NULL OR `bodytrace_period_entry`.`start_date` <= `bodytrace_period_entry`.`end_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `bodytrace_period_log` (
	`user_id` varchar(255) NOT NULL,
	`date` date NOT NULL,
	`feelings` json NOT NULL,
	`flow` varchar(16),
	`note` varchar(500) NOT NULL DEFAULT '',
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bodytrace_period_log_user_id_date_pk` PRIMARY KEY(`user_id`,`date`),
	CONSTRAINT `period_log_values_valid` CHECK(JSON_TYPE(`bodytrace_period_log`.`feelings`) = 'ARRAY' AND (`bodytrace_period_log`.`flow` IS NULL OR `bodytrace_period_log`.`flow` IN ('light', 'medium', 'heavy')))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `bodytrace_period_profile` (
	`user_id` varchar(255) NOT NULL,
	`enabled` boolean NOT NULL DEFAULT false,
	`revision` int NOT NULL DEFAULT 0,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bodytrace_period_profile_user_id` PRIMARY KEY(`user_id`),
	CONSTRAINT `period_profile_revision_valid` CHECK(`bodytrace_period_profile`.`revision` >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
ALTER TABLE `bodytrace_period_entry` ADD CONSTRAINT `bodytrace_period_entry_user_id_bodytrace_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bodytrace_period_log` ADD CONSTRAINT `bodytrace_period_log_user_id_bodytrace_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bodytrace_period_profile` ADD CONSTRAINT `bodytrace_period_profile_user_id_bodytrace_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `period_entry_user_idx` ON `bodytrace_period_entry` (`user_id`,`start_date`);