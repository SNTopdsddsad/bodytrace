CREATE TABLE `bodytrace_meal_copy_request` (
	`user_id` varchar(255) NOT NULL,
	`request_id` varchar(36) NOT NULL,
	`payload_hash` varchar(64) NOT NULL,
	`entry_ids` json NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bodytrace_meal_copy_request_user_id_request_id_pk` PRIMARY KEY(`user_id`,`request_id`),
	CONSTRAINT `meal_copy_request_entries_valid` CHECK(JSON_TYPE(`bodytrace_meal_copy_request`.`entry_ids`) = 'ARRAY')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
ALTER TABLE `bodytrace_meal_copy_request` ADD CONSTRAINT `meal_copy_request_user_fk` FOREIGN KEY (`user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE cascade ON UPDATE no action;