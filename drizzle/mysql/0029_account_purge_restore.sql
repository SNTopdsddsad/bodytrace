CREATE TABLE `bodytrace_account_cleanup` (
	`id` varchar(36) NOT NULL,
	`receipt_digest` varchar(64),
	`kind` enum('cos','apple') NOT NULL,
	`payload` text NOT NULL,
	`next_attempt_at` datetime(3) NOT NULL,
	CONSTRAINT `bodytrace_account_cleanup_id` PRIMARY KEY(`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `bodytrace_deletion_receipt` (
	`digest` varchar(64) NOT NULL,
	`user_id` varchar(255),
	`status` enum('pending','processing','cancelled') NOT NULL,
	`effective_at` datetime(3) NOT NULL,
	`expires_at` datetime(3) NOT NULL,
	CONSTRAINT `bodytrace_deletion_receipt_digest` PRIMARY KEY(`digest`),
	CONSTRAINT `deletion_receipt_user_unique` UNIQUE(`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `bodytrace_detached_apple_purchase` (
	`ledger` enum('primary','sandbox') NOT NULL,
	`original_transaction_id` varchar(191) NOT NULL,
	`app_account_token` varchar(36) NOT NULL,
	`detached_at` datetime(3) NOT NULL,
	`plan` enum('free','pro_monthly','pro_yearly','pro_lifetime') NOT NULL,
	`status` enum('none','trialing','active','grace_period','expired','revoked') NOT NULL,
	`current_period_end` datetime(3),
	`updated_at` datetime(3) NOT NULL,
	CONSTRAINT `detached_apple_pk` PRIMARY KEY(`ledger`,`original_transaction_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
ALTER TABLE `bodytrace_apple_subscription` ADD `detached_at` datetime(3);--> statement-breakpoint
ALTER TABLE `bodytrace_sandbox_apple_subscription` ADD `detached_at` datetime(3);--> statement-breakpoint
CREATE INDEX `account_cleanup_due_idx` ON `bodytrace_account_cleanup` (`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `account_cleanup_receipt_idx` ON `bodytrace_account_cleanup` (`receipt_digest`);--> statement-breakpoint
CREATE INDEX `deletion_receipt_expiry_idx` ON `bodytrace_deletion_receipt` (`expires_at`);
