CREATE TABLE `eye_analysis_results` (
	`sessionId` varchar(64) NOT NULL,
	`telegramUserId` varchar(32) NOT NULL,
	`assetName` varchar(128) NOT NULL,
	`timeframe` varchar(32) NOT NULL,
	`marketVariant` enum('normal','otc','unspecified') NOT NULL DEFAULT 'unspecified',
	`direction` enum('BUY','SELL') NOT NULL,
	`confidence` double NOT NULL,
	`analyzedAt` timestamp NOT NULL,
	`modelVersion` varchar(128) NOT NULL,
	`chartMatch` enum('matched') NOT NULL,
	`deliveryStatus` enum('pending','sent','failed') NOT NULL DEFAULT 'pending',
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `eye_analysis_results_sessionId` PRIMARY KEY(`sessionId`)
);
--> statement-breakpoint
CREATE TABLE `telegram_device_sessions` (
	`id` int AUTO_INCREMENT NOT NULL,
	`tokenHash` varchar(64) NOT NULL,
	`telegramUserId` varchar(32) NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`expiresAt` timestamp NOT NULL,
	`revokedAt` timestamp,
	CONSTRAINT `telegram_device_sessions_id` PRIMARY KEY(`id`),
	CONSTRAINT `telegram_device_sessions_tokenHash_unique` UNIQUE(`tokenHash`),
	CONSTRAINT `telegram_device_sessions_telegramUserId_unique` UNIQUE(`telegramUserId`)
);
--> statement-breakpoint
CREATE TABLE `telegram_link_codes` (
	`id` int AUTO_INCREMENT NOT NULL,
	`codeHash` varchar(64) NOT NULL,
	`telegramUserId` varchar(32) NOT NULL,
	`attempts` int NOT NULL DEFAULT 0,
	`expiresAt` timestamp NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `telegram_link_codes_id` PRIMARY KEY(`id`),
	CONSTRAINT `telegram_link_codes_codeHash_unique` UNIQUE(`codeHash`)
);
