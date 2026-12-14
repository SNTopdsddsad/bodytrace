CREATE TABLE `bodytrace_ai_consent` (
	`user_id` varchar(255) NOT NULL,
	`version` int NOT NULL DEFAULT 1,
	`granted_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bodytrace_ai_consent_user_id` PRIMARY KEY(`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `bodytrace_food_submission` (
	`id` varchar(36) NOT NULL,
	`dedupe_key` varchar(191) NOT NULL,
	`name` varchar(100) NOT NULL,
	`brand` varchar(100),
	`barcode` varchar(32),
	`calories` double NOT NULL,
	`protein` double NOT NULL DEFAULT 0,
	`carbs` double NOT NULL DEFAULT 0,
	`fat` double NOT NULL DEFAULT 0,
	`sodium_mg` double,
	`dietary_fiber` double,
	`sugar` double,
	`serving_grams` double,
	`serving_unit` varchar(16),
	`ingredients` varchar(1000),
	`capture_source` enum('nutrition_table','ingredients_estimate','manual') NOT NULL,
	`submit_count` int NOT NULL DEFAULT 1,
	`status` enum('pending','approved','rejected') NOT NULL DEFAULT 'pending',
	`published_food_code` varchar(32),
	`reviewed_at` datetime(3),
	`review_note` varchar(255),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bodytrace_food_submission_id` PRIMARY KEY(`id`),
	CONSTRAINT `food_sub_dedupe_key_unique` UNIQUE(`dedupe_key`),
	CONSTRAINT `food_submission_values_valid` CHECK(
        `bodytrace_food_submission`.`calories` >= 0 AND `bodytrace_food_submission`.`calories` <= 2000
        AND `bodytrace_food_submission`.`protein` >= 0 AND `bodytrace_food_submission`.`protein` <= 200
        AND `bodytrace_food_submission`.`carbs` >= 0 AND `bodytrace_food_submission`.`carbs` <= 200
        AND `bodytrace_food_submission`.`fat` >= 0 AND `bodytrace_food_submission`.`fat` <= 200
        AND `bodytrace_food_submission`.`submit_count` >= 1
        AND (`bodytrace_food_submission`.`serving_grams` IS NULL OR (`bodytrace_food_submission`.`serving_grams` >= 1 AND `bodytrace_food_submission`.`serving_grams` <= 5000))
        AND (`bodytrace_food_submission`.`sodium_mg` IS NULL OR (`bodytrace_food_submission`.`sodium_mg` >= 0 AND `bodytrace_food_submission`.`sodium_mg` <= 100000))
      )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `bodytrace_promo_code` (
	`code` varchar(64) NOT NULL,
	`grant_plan` enum('pro_monthly','pro_yearly','pro_lifetime') NOT NULL,
	`duration_days` int,
	`max_redemptions` int NOT NULL DEFAULT 1,
	`redeemed_count` int NOT NULL DEFAULT 0,
	`expires_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bodytrace_promo_code_code` PRIMARY KEY(`code`),
	CONSTRAINT `promo_code_values_valid` CHECK(
        `bodytrace_promo_code`.`max_redemptions` >= 1
        AND `bodytrace_promo_code`.`redeemed_count` >= 0
        AND `bodytrace_promo_code`.`redeemed_count` <= `bodytrace_promo_code`.`max_redemptions`
        AND (`bodytrace_promo_code`.`grant_plan` = 'pro_lifetime' OR (`bodytrace_promo_code`.`duration_days` IS NOT NULL AND `bodytrace_promo_code`.`duration_days` > 0))
      )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `bodytrace_subscription_event` (
	`id` varchar(36) NOT NULL,
	`user_id` varchar(255),
	`source` enum('app_store','wechat','alipay','promo_code','admin_grant') NOT NULL,
	`external_event_id` varchar(191) NOT NULL,
	`event_type` varchar(64) NOT NULL,
	`raw_summary` json,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bodytrace_subscription_event_id` PRIMARY KEY(`id`),
	CONSTRAINT `sub_event_external_id_unique` UNIQUE(`external_event_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
CREATE TABLE `bodytrace_user_entitlement` (
	`user_id` varchar(255) NOT NULL,
	`plan` enum('free','pro_monthly','pro_yearly','pro_lifetime') NOT NULL DEFAULT 'free',
	`status` enum('none','trialing','active','grace_period','expired','revoked') NOT NULL DEFAULT 'none',
	`source` enum('app_store','wechat','alipay','promo_code','admin_grant'),
	`external_sub_id` varchar(191),
	`trial_used_at` datetime(3),
	`current_period_end` datetime(3),
	`auto_renew` boolean NOT NULL DEFAULT false,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bodytrace_user_entitlement_user_id` PRIMARY KEY(`user_id`),
	CONSTRAINT `user_entitlement_ext_sub_unique` UNIQUE(`external_sub_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
--> statement-breakpoint
UPDATE `bodytrace_food` SET `brand` = LEFT(`brand`, 100) WHERE `brand` IS NOT NULL AND CHAR_LENGTH(`brand`) > 100;
--> statement-breakpoint
ALTER TABLE `bodytrace_food` MODIFY COLUMN `brand` varchar(100);--> statement-breakpoint
ALTER TABLE `bodytrace_food` ADD `serving_unit` varchar(16);--> statement-breakpoint
ALTER TABLE `bodytrace_food` ADD `sodium_mg` double;--> statement-breakpoint
ALTER TABLE `bodytrace_food` ADD `dietary_fiber` double;--> statement-breakpoint
ALTER TABLE `bodytrace_food` ADD `sugar` double;--> statement-breakpoint
ALTER TABLE `bodytrace_food` ADD `ingredients` varchar(1000);--> statement-breakpoint
ALTER TABLE `bodytrace_food` ADD `barcode` varchar(32);--> statement-breakpoint
ALTER TABLE `bodytrace_food_reference` ADD `aliases` varchar(255);--> statement-breakpoint
ALTER TABLE `bodytrace_food_reference` ADD `sodium_mg` double;--> statement-breakpoint
ALTER TABLE `bodytrace_food_reference` ADD `sugar` double;--> statement-breakpoint
ALTER TABLE `bodytrace_food_reference` ADD `serving_grams` double;--> statement-breakpoint
ALTER TABLE `bodytrace_food_reference` ADD `serving_unit` varchar(16);--> statement-breakpoint
ALTER TABLE `bodytrace_food_reference` ADD `barcode` varchar(32);--> statement-breakpoint
ALTER TABLE `bodytrace_food_reference` ADD `source` enum('cfcd','curated','community') DEFAULT 'cfcd' NOT NULL;--> statement-breakpoint
ALTER TABLE `bodytrace_food_reference` ADD `search_boost` int DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `bodytrace_meal_entry` ADD `reference_code` varchar(32);--> statement-breakpoint
ALTER TABLE `bodytrace_ai_consent` ADD CONSTRAINT `bodytrace_ai_consent_user_id_bodytrace_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bodytrace_subscription_event` ADD CONSTRAINT `bodytrace_subscription_event_user_id_bodytrace_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bodytrace_user_entitlement` ADD CONSTRAINT `bodytrace_user_entitlement_user_id_bodytrace_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `bodytrace_user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `food_sub_status_hot_idx` ON `bodytrace_food_submission` (`status`,`submit_count`,`updated_at`);--> statement-breakpoint
CREATE INDEX `food_sub_barcode_idx` ON `bodytrace_food_submission` (`barcode`);--> statement-breakpoint
CREATE INDEX `sub_event_user_created_idx` ON `bodytrace_subscription_event` (`user_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `bodytrace_food` ADD CONSTRAINT `food_values_valid` CHECK (
        `bodytrace_food`.`calories` >= 0 AND `bodytrace_food`.`calories` <= 2000
        AND `bodytrace_food`.`protein` >= 0 AND `bodytrace_food`.`protein` <= 200
        AND `bodytrace_food`.`carbs` >= 0 AND `bodytrace_food`.`carbs` <= 200
        AND `bodytrace_food`.`fat` >= 0 AND `bodytrace_food`.`fat` <= 200
        AND (`bodytrace_food`.`serving_grams` IS NULL OR (`bodytrace_food`.`serving_grams` >= 1 AND `bodytrace_food`.`serving_grams` <= 5000))
        AND (`bodytrace_food`.`sodium_mg` IS NULL OR (`bodytrace_food`.`sodium_mg` >= 0 AND `bodytrace_food`.`sodium_mg` <= 100000))
        AND (`bodytrace_food`.`dietary_fiber` IS NULL OR (`bodytrace_food`.`dietary_fiber` >= 0 AND `bodytrace_food`.`dietary_fiber` <= 100))
        AND (`bodytrace_food`.`sugar` IS NULL OR (`bodytrace_food`.`sugar` >= 0 AND `bodytrace_food`.`sugar` <= 200))
      );--> statement-breakpoint
CREATE INDEX `food_user_name_brand_idx` ON `bodytrace_food` (`user_id`,`name`,`brand`);--> statement-breakpoint
CREATE INDEX `food_user_barcode_idx` ON `bodytrace_food` (`user_id`,`barcode`);--> statement-breakpoint
CREATE INDEX `food_reference_barcode_idx` ON `bodytrace_food_reference` (`barcode`);--> statement-breakpoint
CREATE INDEX `meal_entry_user_ref_idx` ON `bodytrace_meal_entry` (`user_id`,`reference_code`);