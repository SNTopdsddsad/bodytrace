ALTER TABLE `bodytrace_meal_photo` ADD `is_cover` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `bodytrace_meal_photo` ADD `aesthetic_score` decimal(4,3);--> statement-breakpoint
ALTER TABLE `bodytrace_meal_photo` ADD `is_utility` boolean;--> statement-breakpoint
ALTER TABLE `bodytrace_meal_photo` ADD `is_low_quality` boolean;--> statement-breakpoint
CREATE INDEX `buddy_nudge_link_date_created_idx` ON `bodytrace_buddy_nudge` (`link_id`,`biz_date`,`created_at`);