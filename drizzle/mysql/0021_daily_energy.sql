CREATE TABLE `bodytrace_daily_energy` (
	`user_id` varchar(255) NOT NULL,
	`date` date NOT NULL,
	`active_kcal` int,
	`basal_kcal` int,
	`estimated_bmr` int,
	`steps` int,
	`synced_at` datetime(3) NOT NULL,
	`last_complete_at` datetime(3),
	`finalized` boolean NOT NULL,
	CONSTRAINT `bodytrace_daily_energy_user_id_date_pk` PRIMARY KEY(`user_id`,`date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `bodytrace_energy_consent` (
	`user_id` varchar(255) NOT NULL,
	`sync_id` varchar(36),
	`revision` int NOT NULL,
	`version` int NOT NULL,
	`granted_at` datetime(3),
	CONSTRAINT `bodytrace_energy_consent_user_id` PRIMARY KEY(`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
ALTER TABLE `bodytrace_daily_energy` ADD CONSTRAINT `bodytrace_daily_energy_user_id_bodytrace_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bodytrace_energy_consent` ADD CONSTRAINT `bodytrace_energy_consent_user_id_bodytrace_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE cascade ON UPDATE no action;
