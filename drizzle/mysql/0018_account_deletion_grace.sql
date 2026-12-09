ALTER TABLE `bodytrace_user` MODIFY COLUMN `phone_number` varchar(64);--> statement-breakpoint
ALTER TABLE `bodytrace_user` ADD `deletion_requested_at` datetime(3);--> statement-breakpoint
ALTER TABLE `bodytrace_user` ADD `deleted_at` datetime(3);--> statement-breakpoint
ALTER TABLE `bodytrace_user` ADD `deletion_restored_at` datetime(3);--> statement-breakpoint
CREATE INDEX `user_deletion_lifecycle_idx` ON `bodytrace_user` (`deleted_at`,`deletion_requested_at`);--> statement-breakpoint
CREATE INDEX `verification_identifier_idx` ON `bodytrace_verification` (`identifier`);