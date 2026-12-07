CREATE TABLE `eye_control_commands` (
	`id` varchar(36) NOT NULL,
	`telegramUserId` varchar(32) NOT NULL,
	`action` enum('start','stop') NOT NULL,
	`status` enum('pending','delivered','started','stopped','cancelled','failed','expired') NOT NULL DEFAULT 'pending',
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`expiresAt` timestamp NOT NULL,
	`deliveredAt` timestamp,
	`acknowledgedAt` timestamp,
	CONSTRAINT `eye_control_commands_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `telegram_device_sessions` ADD `lastSeenAt` timestamp;--> statement-breakpoint
ALTER TABLE `telegram_device_sessions` ADD `captureState` enum('idle','capturing') DEFAULT 'idle' NOT NULL;--> statement-breakpoint
CREATE INDEX `eye_control_commands_user_created_idx` ON `eye_control_commands` (`telegramUserId`,`createdAt`);