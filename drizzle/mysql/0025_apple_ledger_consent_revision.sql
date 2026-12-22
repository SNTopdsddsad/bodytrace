CREATE TABLE `bodytrace_apple_store_ledger` (
	`id` int NOT NULL,
	`environment` enum('Production','Sandbox') NOT NULL,
	CONSTRAINT `bodytrace_apple_store_ledger_id` PRIMARY KEY(`id`),
	CONSTRAINT `apple_store_ledger_environment_unique` UNIQUE(`environment`),
	CONSTRAINT `apple_store_ledger_singleton` CHECK(`id` = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `bodytrace_apple_subscription` (
	`original_transaction_id` varchar(191) NOT NULL,
	`user_id` varchar(255),
	`environment` enum('Production','Sandbox') NOT NULL,
	`app_account_token` varchar(36) NOT NULL,
	`transaction_id` varchar(191) NOT NULL,
	`plan` enum('free','pro_monthly','pro_yearly','pro_lifetime') NOT NULL,
	`status` enum('none','trialing','active','grace_period','expired','revoked') NOT NULL,
	`purchase_date` datetime(3) NOT NULL,
	`expires_date` datetime(3),
	`current_period_end` datetime(3),
	`revocation_date` datetime(3),
	`signed_date` datetime(3) NOT NULL,
	`renewal_signed_date` datetime(3),
	`auto_renew` boolean NOT NULL DEFAULT false,
	CONSTRAINT `bodytrace_apple_subscription_original_transaction_id` PRIMARY KEY(`original_transaction_id`),
	CONSTRAINT `apple_subscription_tx_unique` UNIQUE(`transaction_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
ALTER TABLE `bodytrace_user` ADD `ai_consent_revision` int DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `bodytrace_apple_subscription` ADD CONSTRAINT `bodytrace_apple_subscription_user_id_bodytrace_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `bodytrace_apple_subscription` ADD CONSTRAINT `apple_subscription_environment_fk` FOREIGN KEY (`environment`) REFERENCES `bodytrace_apple_store_ledger`(`environment`) ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX `apple_subscription_user_idx` ON `bodytrace_apple_subscription` (`user_id`);
--> statement-breakpoint
INSERT INTO `bodytrace_apple_store_ledger` (`id`, `environment`) VALUES (1, 'Production');
