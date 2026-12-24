CREATE TABLE `bodytrace_sandbox_apple_subscription` (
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
	CONSTRAINT `bodytrace_sandbox_apple_subscription_original_transaction_id` PRIMARY KEY(`original_transaction_id`),
	CONSTRAINT `sandbox_apple_subscription_tx_unique` UNIQUE(`transaction_id`),
	CONSTRAINT `sandbox_apple_environment` CHECK(`environment` = 'Sandbox')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `bodytrace_sandbox_subscription_event` (
	`id` varchar(36) NOT NULL,
	`user_id` varchar(255),
	`source` enum('app_store','wechat','alipay','promo_code','admin_grant') NOT NULL,
	`external_event_id` varchar(191) NOT NULL,
	`event_type` varchar(64) NOT NULL,
	`raw_summary` json,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bodytrace_sandbox_subscription_event_id` PRIMARY KEY(`id`),
	CONSTRAINT `sandbox_sub_event_external_id_unique` UNIQUE(`external_event_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `bodytrace_sandbox_user_entitlement` (
	`user_id` varchar(255) NOT NULL,
	`plan` enum('free','pro_monthly','pro_yearly','pro_lifetime') NOT NULL DEFAULT 'free',
	`status` enum('none','trialing','active','grace_period','expired','revoked') NOT NULL DEFAULT 'none',
	`source` enum('app_store','wechat','alipay','promo_code','admin_grant'),
	`external_sub_id` varchar(191),
	`trial_used_at` datetime(3),
	`current_period_end` datetime(3),
	`auto_renew` boolean NOT NULL DEFAULT false,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bodytrace_sandbox_user_entitlement_user_id` PRIMARY KEY(`user_id`),
	CONSTRAINT `sandbox_user_entitlement_ext_sub_unique` UNIQUE(`external_sub_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
ALTER TABLE `bodytrace_sandbox_apple_subscription` ADD CONSTRAINT `sandbox_apple_user_fk` FOREIGN KEY (`user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `bodytrace_sandbox_subscription_event` ADD CONSTRAINT `sandbox_event_user_fk` FOREIGN KEY (`user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE `bodytrace_sandbox_user_entitlement` ADD CONSTRAINT `bodytrace_sandbox_user_entitlement_user_id_bodytrace_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX `sandbox_apple_subscription_user_idx` ON `bodytrace_sandbox_apple_subscription` (`user_id`);
--> statement-breakpoint
CREATE INDEX `sandbox_sub_event_user_created_idx` ON `bodytrace_sandbox_subscription_event` (`user_id`,`created_at`);
