CREATE TABLE `invitation_mails` (
	`id` text PRIMARY KEY NOT NULL,
	`sender_id` text NOT NULL,
	`email` text NOT NULL,
	`sent_at` text NOT NULL,
	FOREIGN KEY (`sender_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `invitation_mails_sender_idx` ON `invitation_mails` (`sender_id`,`sent_at`);--> statement-breakpoint
CREATE INDEX `invitation_mails_sent_at_idx` ON `invitation_mails` (`sent_at`);