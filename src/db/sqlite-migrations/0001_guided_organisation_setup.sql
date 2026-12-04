ALTER TABLE `orgs` ADD `setup_dismissed_at` integer;--> statement-breakpoint
ALTER TABLE `orgs` ADD `setup_dismissed_by` text REFERENCES volunteers(id);--> statement-breakpoint
ALTER TABLE `orgs` ADD `setup_skipped_steps` text DEFAULT '[]' NOT NULL;