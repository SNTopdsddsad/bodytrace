CREATE TABLE `bodytrace_buddy_invite` (
	`id` varchar(36) NOT NULL,
	`creator_user_id` varchar(255) NOT NULL,
	`code` varchar(6) NOT NULL,
	`expires_at` datetime(3) NOT NULL,
	`used_by_user_id` varchar(255),
	`used_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bodytrace_buddy_invite_id` PRIMARY KEY(`id`),
	CONSTRAINT `buddy_invite_code_unique` UNIQUE(`code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `bodytrace_buddy_link` (
	`id` varchar(36) NOT NULL,
	`user_a_id` varchar(255) NOT NULL,
	`user_b_id` varchar(255) NOT NULL,
	`status` enum('active','unbound') NOT NULL DEFAULT 'active',
	`unbound_by_user_id` varchar(255),
	`unbound_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bodytrace_buddy_link_id` PRIMARY KEY(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `bodytrace_buddy_member` (
	`user_id` varchar(255) NOT NULL,
	`link_id` varchar(36) NOT NULL,
	`buddy_user_id` varchar(255) NOT NULL,
	`share_photos` boolean NOT NULL DEFAULT true,
	`share_calories` boolean NOT NULL DEFAULT true,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bodytrace_buddy_member_user_id` PRIMARY KEY(`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `bodytrace_buddy_nudge` (
	`id` varchar(36) NOT NULL,
	`link_id` varchar(36) NOT NULL,
	`sender_user_id` varchar(255) NOT NULL,
	`receiver_user_id` varchar(255) NOT NULL,
	`preset_key` enum('remind_meal','share_photo','remind_supplement','cheer') NOT NULL,
	`message` varchar(120) NOT NULL,
	`biz_date` date NOT NULL,
	`request_id` varchar(36),
	`read_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bodytrace_buddy_nudge_id` PRIMARY KEY(`id`),
	CONSTRAINT `buddy_nudge_sender_request_unique` UNIQUE(`sender_user_id`,`request_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `bodytrace_device_token` (
	`id` varchar(36) NOT NULL,
	`user_id` varchar(255) NOT NULL,
	`device_id` varchar(128) NOT NULL,
	`platform` enum('ios','android') NOT NULL DEFAULT 'ios',
	`apns_token` varchar(255),
	`apns_environment` enum('sandbox','production') NOT NULL DEFAULT 'production',
	`widget_token_hash` varchar(64),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bodytrace_device_token_id` PRIMARY KEY(`id`),
	CONSTRAINT `device_token_user_device_unique` UNIQUE(`user_id`,`device_id`),
	CONSTRAINT `device_token_widget_hash_unique` UNIQUE(`widget_token_hash`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
ALTER TABLE `bodytrace_buddy_invite` ADD CONSTRAINT `bodytrace_buddy_invite_creator_user_id_bodytrace_user_id_fk` FOREIGN KEY (`creator_user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bodytrace_buddy_invite` ADD CONSTRAINT `bodytrace_buddy_invite_used_by_user_id_bodytrace_user_id_fk` FOREIGN KEY (`used_by_user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bodytrace_buddy_link` ADD CONSTRAINT `bodytrace_buddy_link_user_a_id_bodytrace_user_id_fk` FOREIGN KEY (`user_a_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bodytrace_buddy_link` ADD CONSTRAINT `bodytrace_buddy_link_user_b_id_bodytrace_user_id_fk` FOREIGN KEY (`user_b_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bodytrace_buddy_link` ADD CONSTRAINT `bodytrace_buddy_link_unbound_by_user_id_bodytrace_user_id_fk` FOREIGN KEY (`unbound_by_user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bodytrace_buddy_member` ADD CONSTRAINT `bodytrace_buddy_member_user_id_bodytrace_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bodytrace_buddy_member` ADD CONSTRAINT `bodytrace_buddy_member_link_id_bodytrace_buddy_link_id_fk` FOREIGN KEY (`link_id`) REFERENCES `bodytrace_buddy_link`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bodytrace_buddy_member` ADD CONSTRAINT `bodytrace_buddy_member_buddy_user_id_bodytrace_user_id_fk` FOREIGN KEY (`buddy_user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bodytrace_buddy_nudge` ADD CONSTRAINT `bodytrace_buddy_nudge_link_id_bodytrace_buddy_link_id_fk` FOREIGN KEY (`link_id`) REFERENCES `bodytrace_buddy_link`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bodytrace_buddy_nudge` ADD CONSTRAINT `bodytrace_buddy_nudge_sender_user_id_bodytrace_user_id_fk` FOREIGN KEY (`sender_user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bodytrace_buddy_nudge` ADD CONSTRAINT `bodytrace_buddy_nudge_receiver_user_id_bodytrace_user_id_fk` FOREIGN KEY (`receiver_user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bodytrace_device_token` ADD CONSTRAINT `bodytrace_device_token_user_id_bodytrace_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `buddy_invite_creator_idx` ON `bodytrace_buddy_invite` (`creator_user_id`);--> statement-breakpoint
CREATE INDEX `buddy_link_user_a_status_idx` ON `bodytrace_buddy_link` (`user_a_id`,`status`);--> statement-breakpoint
CREATE INDEX `buddy_link_user_b_status_idx` ON `bodytrace_buddy_link` (`user_b_id`,`status`);--> statement-breakpoint
CREATE INDEX `buddy_member_link_idx` ON `bodytrace_buddy_member` (`link_id`);--> statement-breakpoint
CREATE INDEX `buddy_member_buddy_idx` ON `bodytrace_buddy_member` (`buddy_user_id`);--> statement-breakpoint
CREATE INDEX `buddy_nudge_link_sender_created_idx` ON `bodytrace_buddy_nudge` (`link_id`,`sender_user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `buddy_nudge_receiver_read_created_idx` ON `bodytrace_buddy_nudge` (`receiver_user_id`,`read_at`,`created_at`);--> statement-breakpoint
CREATE INDEX `device_token_user_idx` ON `bodytrace_device_token` (`user_id`);--> statement-breakpoint
CREATE INDEX `device_token_apns_idx` ON `bodytrace_device_token` (`apns_token`);