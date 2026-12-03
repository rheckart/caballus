CREATE TABLE `alerts` (
	`id` text PRIMARY KEY NOT NULL,
	`horse_id` text NOT NULL,
	`kind` text NOT NULL,
	`text` text NOT NULL,
	`raised_by` text NOT NULL,
	`raised_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`ended_at` integer,
	`ended_by` text,
	`ending_reason` text,
	FOREIGN KEY (`horse_id`) REFERENCES `horses`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`raised_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`ended_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `alerts_horse` ON `alerts` (`horse_id`);--> statement-breakpoint
CREATE TABLE `announcements` (
	`id` text PRIMARY KEY NOT NULL,
	`text` text NOT NULL,
	`expires_on` text NOT NULL,
	`authored_by` text NOT NULL,
	`authored_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`last_edited_by` text,
	`last_edited_at` integer,
	`urgent_sent_at` integer,
	`urgent_sent_by` text,
	FOREIGN KEY (`authored_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`last_edited_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`urgent_sent_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `announcements_expires_on` ON `announcements` (`expires_on`);--> statement-breakpoint
CREATE TABLE `attendance` (
	`id` text PRIMARY KEY NOT NULL,
	`volunteer_id` text NOT NULL,
	`shift_id` text,
	`category` text NOT NULL,
	`description` text,
	`arrived_at` integer NOT NULL,
	`arrived_recorded_by` text NOT NULL,
	`departed_at` integer,
	`departed_recorded_by` text,
	`supervising_adult_id` text,
	`supervising_adult_phone` text,
	`attestation_relationship` text,
	FOREIGN KEY (`volunteer_id`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`shift_id`) REFERENCES `shifts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`arrived_recorded_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`departed_recorded_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`supervising_adult_id`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `attendance_volunteer` ON `attendance` (`volunteer_id`,`arrived_at`);--> statement-breakpoint
CREATE INDEX `attendance_shift` ON `attendance` (`shift_id`);--> statement-breakpoint
CREATE TABLE `audit_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`actor_volunteer_id` text,
	`recorded_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`entity` text NOT NULL,
	`entity_id` text NOT NULL,
	`field` text,
	`before` text,
	`after` text,
	`reason` text,
	FOREIGN KEY (`actor_volunteer_id`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `audit_entries_entity` ON `audit_entries` (`entity`,`entity_id`);--> statement-breakpoint
CREATE INDEX `audit_entries_recorded_at` ON `audit_entries` (`recorded_at`);--> statement-breakpoint
CREATE TABLE `contacts` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`number` text NOT NULL,
	`hours` text,
	`purpose` text NOT NULL,
	`pinned` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `contacts_one_pinned` ON `contacts` (`pinned`) WHERE pinned = 1;--> statement-breakpoint
CREATE TABLE `days_of_supply_readings` (
	`id` text PRIMARY KEY NOT NULL,
	`product_id` text NOT NULL,
	`days_remaining` real NOT NULL,
	`counted_on` text NOT NULL,
	`recorded_by` text NOT NULL,
	`recorded_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`recorded_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `days_of_supply_readings_product` ON `days_of_supply_readings` (`product_id`,`counted_on`);--> statement-breakpoint
CREATE TABLE `escalation_comments` (
	`id` text PRIMARY KEY NOT NULL,
	`escalation_id` text NOT NULL,
	`text` text NOT NULL,
	`authored_by` text NOT NULL,
	`authored_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	FOREIGN KEY (`escalation_id`) REFERENCES `escalations`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`authored_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `escalation_comments_escalation` ON `escalation_comments` (`escalation_id`);--> statement-breakpoint
CREATE TABLE `escalations` (
	`id` text PRIMARY KEY NOT NULL,
	`observation_id` text NOT NULL,
	`scope` text NOT NULL,
	`framing` text NOT NULL,
	`escalated_by` text NOT NULL,
	`escalated_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`closed_at` integer,
	`closed_by` text,
	`closing_note` text,
	FOREIGN KEY (`observation_id`) REFERENCES `observations`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`escalated_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`closed_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `escalations_observation` ON `escalations` (`observation_id`);--> statement-breakpoint
CREATE INDEX `escalations_scope` ON `escalations` (`scope`);--> statement-breakpoint
CREATE TABLE `feed_schedule_lines` (
	`id` text PRIMARY KEY NOT NULL,
	`version_id` text NOT NULL,
	`product_id` text NOT NULL,
	`amount` text NOT NULL,
	`route` text NOT NULL,
	FOREIGN KEY (`version_id`) REFERENCES `feed_schedule_versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `feed_schedule_lines_version` ON `feed_schedule_lines` (`version_id`);--> statement-breakpoint
CREATE TABLE `feed_schedule_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`horse_id` text NOT NULL,
	`shift_type` text NOT NULL,
	`valid_from` text NOT NULL,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`created_by` text,
	FOREIGN KEY (`horse_id`) REFERENCES `horses`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`shift_type`) REFERENCES `shift_types`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `feed_schedule_versions_current` ON `feed_schedule_versions` (`horse_id`,`shift_type`,`valid_from`);--> statement-breakpoint
CREATE TABLE `horse_measurements` (
	`id` text PRIMARY KEY NOT NULL,
	`horse_id` text NOT NULL,
	`kind` text NOT NULL,
	`value` real NOT NULL,
	`method` text,
	`taken_on` text NOT NULL,
	`recorded_by` text,
	`recorded_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	FOREIGN KEY (`horse_id`) REFERENCES `horses`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`recorded_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `horse_measurements_horse` ON `horse_measurements` (`horse_id`,`kind`,`taken_on`);--> statement-breakpoint
CREATE TABLE `horse_space_assignments` (
	`horse_id` text NOT NULL,
	`kind` text NOT NULL,
	`space_id` text NOT NULL,
	`assigned_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`assigned_by` text,
	PRIMARY KEY(`horse_id`, `kind`),
	FOREIGN KEY (`horse_id`) REFERENCES `horses`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`assigned_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `horse_space_assignments_space` ON `horse_space_assignments` (`space_id`);--> statement-breakpoint
CREATE TABLE `horses` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`halter_colour` text,
	`blanket_size` text,
	`height` text,
	`photo_url` text,
	`departed_on` text,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `idempotency_keys` (
	`idempotency_key` text PRIMARY KEY NOT NULL,
	`route` text NOT NULL,
	`fingerprint` text NOT NULL,
	`status` integer,
	`response` text,
	`recorded_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idempotency_keys_recorded_at` ON `idempotency_keys` (`recorded_at`);--> statement-breakpoint
CREATE TABLE `item_outcomes` (
	`id` text PRIMARY KEY NOT NULL,
	`item_id` text NOT NULL,
	`shift_id` text NOT NULL,
	`outcome` text NOT NULL,
	`reason` text,
	`claimed_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`claimed_by` text NOT NULL,
	`late` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`shift_id`) REFERENCES `shifts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`claimed_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `item_outcomes_item` ON `item_outcomes` (`item_id`);--> statement-breakpoint
CREATE TABLE `items` (
	`id` text PRIMARY KEY NOT NULL,
	`day` text NOT NULL,
	`shift_id` text,
	`kind` text NOT NULL,
	`task_id` text,
	`subject_kind` text NOT NULL,
	`horse_id` text,
	`space_id` text,
	`priority` text NOT NULL,
	`requires_medication_authority` integer DEFAULT false NOT NULL,
	`instruction_text` text NOT NULL,
	`assigned_shift_type` text,
	`assignment_undecided` integer DEFAULT false NOT NULL,
	`prep_for_shift_type` text,
	`closing` integer DEFAULT false NOT NULL,
	`condition_name` text,
	`condition_reading_id` text,
	`materialization_key` text NOT NULL,
	`materialized_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`assigned_to_volunteer_id` text,
	`assigned_at` integer,
	`assigned_by` text,
	`added_by` text,
	`note` text,
	FOREIGN KEY (`shift_id`) REFERENCES `shifts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`horse_id`) REFERENCES `horses`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`assigned_shift_type`) REFERENCES `shift_types`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`prep_for_shift_type`) REFERENCES `shift_types`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`condition_reading_id`) REFERENCES `weather_readings`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`assigned_to_volunteer_id`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`assigned_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`added_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "items_note_is_by_hand" CHECK("items"."note" is null or "items"."added_by" is not null)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `items_materialization_key` ON `items` (`materialization_key`);--> statement-breakpoint
CREATE INDEX `items_shift` ON `items` (`shift_id`);--> statement-breakpoint
CREATE INDEX `items_day` ON `items` (`day`);--> statement-breakpoint
CREATE TABLE `medication_authority` (
	`volunteer_id` text PRIMARY KEY NOT NULL,
	`granted_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`granted_by` text,
	`revoked_at` integer,
	`revoked_by` text,
	FOREIGN KEY (`volunteer_id`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`granted_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`revoked_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `observations` (
	`id` text PRIMARY KEY NOT NULL,
	`attendance_id` text,
	`shift_id` text,
	`text` text NOT NULL,
	`subject_kind` text,
	`subject_id` text,
	`subject_label` text,
	`recorded_by` text NOT NULL,
	`observed_by` text NOT NULL,
	`recorded_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`dispositioned_at` integer,
	`dispositioned_by` text,
	`disposition` text,
	FOREIGN KEY (`attendance_id`) REFERENCES `attendance`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`shift_id`) REFERENCES `shifts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`recorded_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`observed_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`dispositioned_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "observations_one_anchor" CHECK(("observations"."attendance_id" is null) <> ("observations"."shift_id" is null))
);
--> statement-breakpoint
CREATE INDEX `observations_attendance` ON `observations` (`attendance_id`);--> statement-breakpoint
CREATE INDEX `observations_shift` ON `observations` (`shift_id`);--> statement-breakpoint
CREATE INDEX `observations_subject` ON `observations` (`subject_kind`,`subject_id`);--> statement-breakpoint
CREATE TABLE `orgs` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`time_zone` text NOT NULL,
	`barn_latitude` real,
	`barn_longitude` real,
	`orientation_required` integer DEFAULT true NOT NULL,
	`release_required` integer DEFAULT true NOT NULL,
	`consent_required` integer DEFAULT true NOT NULL,
	`uses_medication_authority` integer DEFAULT true NOT NULL,
	`uses_leads` integer DEFAULT true NOT NULL,
	`uses_weather` integer DEFAULT true NOT NULL,
	`uses_supplies` integer DEFAULT true NOT NULL,
	`uses_board` integer DEFAULT true NOT NULL,
	`uses_attendance` integer DEFAULT true NOT NULL,
	`uses_horse_records` integer DEFAULT true NOT NULL,
	`uses_urgent_sms` integer DEFAULT true NOT NULL,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	CONSTRAINT "orgs_barn_both_or_neither" CHECK(("orgs"."barn_latitude" is null) = ("orgs"."barn_longitude" is null)),
	CONSTRAINT "orgs_features_have_what_they_need" CHECK("orgs"."uses_horse_records" or not ("orgs"."uses_board" or "orgs"."uses_medication_authority")),
	CONSTRAINT "orgs_barn_on_the_globe" CHECK("orgs"."barn_latitude" between -90 and 90 and "orgs"."barn_longitude" between -180 and 180)
);
--> statement-breakpoint
CREATE TABLE `outbox_email` (
	`id` text PRIMARY KEY NOT NULL,
	`batch_id` text NOT NULL,
	`kind` text NOT NULL,
	`recipient` text NOT NULL,
	`subject` text NOT NULL,
	`body` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`sent_at` integer
);
--> statement-breakpoint
CREATE INDEX `outbox_email_batch_idx` ON `outbox_email` (`batch_id`);--> statement-breakpoint
CREATE INDEX `outbox_email_pending_idx` ON `outbox_email` (`status`,`created_at`);--> statement-breakpoint
CREATE TABLE `outbox_sms` (
	`id` text PRIMARY KEY NOT NULL,
	`batch_id` text NOT NULL,
	`kind` text NOT NULL,
	`volunteer_id` text,
	`recipient` text NOT NULL,
	`body` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`sent_at` integer,
	FOREIGN KEY (`volunteer_id`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `outbox_sms_created_idx` ON `outbox_sms` (`created_at`);--> statement-breakpoint
CREATE INDEX `outbox_sms_batch_idx` ON `outbox_sms` (`batch_id`);--> statement-breakpoint
CREATE INDEX `outbox_sms_pending_idx` ON `outbox_sms` (`status`,`created_at`);--> statement-breakpoint
CREATE TABLE `products` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`supplier_id` text,
	`prescription` integer DEFAULT false NOT NULL,
	`reorder_point_days` integer,
	`ordering_note` text,
	`retired_on` text,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	FOREIGN KEY (`supplier_id`) REFERENCES `suppliers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `products_supplier` ON `products` (`supplier_id`);--> statement-breakpoint
CREATE TABLE `release_signatures` (
	`id` text PRIMARY KEY NOT NULL,
	`volunteer_id` text NOT NULL,
	`release_version_id` text NOT NULL,
	`signed_on` text NOT NULL,
	`by_parent` integer DEFAULT false NOT NULL,
	`recorded_by` text,
	`recorded_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`revoked_at` integer,
	`revoked_by` text,
	FOREIGN KEY (`volunteer_id`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`release_version_id`) REFERENCES `release_versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`recorded_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`revoked_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `release_signatures_volunteer` ON `release_signatures` (`volunteer_id`);--> statement-breakpoint
CREATE TABLE `release_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`label` text NOT NULL,
	`valid_from` text NOT NULL,
	`obsoletes_prior` integer DEFAULT false NOT NULL,
	`published_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`published_by` text,
	FOREIGN KEY (`published_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `release_versions_valid_from` ON `release_versions` (`valid_from`);--> statement-breakpoint
CREATE TABLE `reorder_comments` (
	`id` text PRIMARY KEY NOT NULL,
	`reorder_id` text NOT NULL,
	`text` text NOT NULL,
	`authored_by` text NOT NULL,
	`authored_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	FOREIGN KEY (`reorder_id`) REFERENCES `reorders`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`authored_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `reorder_comments_reorder` ON `reorder_comments` (`reorder_id`);--> statement-breakpoint
CREATE TABLE `reorders` (
	`id` text PRIMARY KEY NOT NULL,
	`product_id` text NOT NULL,
	`escalation_id` text,
	`opened_by` text NOT NULL,
	`opened_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`closed_at` integer,
	`closed_by` text,
	`closing_note` text,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`escalation_id`) REFERENCES `escalations`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`opened_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`closed_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `reorders_product` ON `reorders` (`product_id`);--> statement-breakpoint
CREATE INDEX `reorders_open` ON `reorders` (`closed_at`);--> statement-breakpoint
CREATE TABLE `session` (
	`id` text PRIMARY KEY NOT NULL,
	`token` text NOT NULL,
	`volunteer_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`ip_address` text,
	`user_agent` text,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`updated_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	FOREIGN KEY (`volunteer_id`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_token_unique` ON `session` (`token`);--> statement-breakpoint
CREATE INDEX `session_volunteer_id` ON `session` (`volunteer_id`);--> statement-breakpoint
CREATE TABLE `shift_notes` (
	`id` text PRIMARY KEY NOT NULL,
	`shift_id` text NOT NULL,
	`day` text NOT NULL,
	`text` text NOT NULL,
	`horse_id` text,
	`authored_by` text NOT NULL,
	`authored_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`post_close` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`shift_id`) REFERENCES `shifts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`horse_id`) REFERENCES `horses`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`authored_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `shift_notes_day` ON `shift_notes` (`day`);--> statement-breakpoint
CREATE TABLE `shift_pattern_roster` (
	`pattern_id` text NOT NULL,
	`volunteer_id` text NOT NULL,
	`position` text NOT NULL,
	`assigned_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`assigned_by` text,
	PRIMARY KEY(`pattern_id`, `volunteer_id`),
	FOREIGN KEY (`pattern_id`) REFERENCES `shift_patterns`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`volunteer_id`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`assigned_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `shift_pattern_roster_volunteer` ON `shift_pattern_roster` (`volunteer_id`);--> statement-breakpoint
CREATE TABLE `shift_patterns` (
	`id` text PRIMARY KEY NOT NULL,
	`weekday` text NOT NULL,
	`shift_type` text NOT NULL,
	`start_time` text NOT NULL,
	`target_headcount` integer NOT NULL,
	`retired_at` integer,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`created_by` text,
	FOREIGN KEY (`shift_type`) REFERENCES `shift_types`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `shift_patterns_weekday` ON `shift_patterns` (`weekday`);--> statement-breakpoint
CREATE UNIQUE INDEX `shift_patterns_live_occurrence` ON `shift_patterns` (`weekday`,`shift_type`) WHERE retired_at is null;--> statement-breakpoint
CREATE TABLE `shift_roster` (
	`id` text PRIMARY KEY NOT NULL,
	`shift_id` text NOT NULL,
	`volunteer_id` text NOT NULL,
	`position` text NOT NULL,
	`origin` text NOT NULL,
	`added_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`added_by` text,
	`ended_at` integer,
	`ended_kind` text,
	`ended_reason` text,
	`ended_by` text,
	FOREIGN KEY (`shift_id`) REFERENCES `shifts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`volunteer_id`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`added_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`ended_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shift_roster_person` ON `shift_roster` (`shift_id`,`volunteer_id`);--> statement-breakpoint
CREATE INDEX `shift_roster_volunteer` ON `shift_roster` (`volunteer_id`);--> statement-breakpoint
CREATE TABLE `shift_types` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`position` integer NOT NULL,
	`retired_on` text,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`created_by` text,
	FOREIGN KEY (`created_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `shifts` (
	`id` text PRIMARY KEY NOT NULL,
	`pattern_id` text,
	`day` text NOT NULL,
	`shift_type` text,
	`start_time` text NOT NULL,
	`target_headcount` integer NOT NULL,
	`staffing_mode` text NOT NULL,
	`purpose` text,
	`short_declared_at` integer,
	`short_declared_by` text,
	`short_cleared_at` integer,
	`short_cleared_by` text,
	`urgent_sent_at` integer,
	`urgent_sent_by` text,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`created_by` text,
	`closed_at` integer,
	`closed_by` text,
	FOREIGN KEY (`pattern_id`) REFERENCES `shift_patterns`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`shift_type`) REFERENCES `shift_types`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`short_declared_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`short_cleared_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`urgent_sent_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`closed_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "shifts_pop_up_has_no_type" CHECK("shifts"."shift_type" is not null or "shifts"."pattern_id" is null)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shifts_occurrence` ON `shifts` (`pattern_id`,`day`);--> statement-breakpoint
CREATE INDEX `shifts_day` ON `shifts` (`day`);--> statement-breakpoint
CREATE TABLE `spaces` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`retired_on` text,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `standing_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`text` text NOT NULL,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `suppliers` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`url` text,
	`note` text,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sync_events` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`topic` text NOT NULL,
	`entity_id` text NOT NULL,
	`kind` text NOT NULL,
	`payload` text NOT NULL,
	`recorded_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `sync_events_topic_seq` ON `sync_events` (`topic`,`seq`);--> statement-breakpoint
CREATE INDEX `sync_events_entity_seq` ON `sync_events` (`entity_id`,`seq`);--> statement-breakpoint
CREATE TABLE `task_assignments` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`horse_id` text,
	`space_id` text,
	`stance` text NOT NULL,
	`shift_type` text,
	`instruction_text` text,
	`valid_from` text NOT NULL,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`created_by` text,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`horse_id`) REFERENCES `horses`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`shift_type`) REFERENCES `shift_types`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `task_assignments_current` ON `task_assignments` (`task_id`,`horse_id`,`space_id`,`valid_from`);--> statement-breakpoint
CREATE TABLE `tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`subject_kind` text NOT NULL,
	`priority` text NOT NULL,
	`period` text NOT NULL,
	`requires_medication_authority` integer DEFAULT false NOT NULL,
	`condition_name` text,
	`prep_for_shift_type` text,
	`tolerance_count` integer,
	`closing` integer DEFAULT false NOT NULL,
	`instruction_text` text NOT NULL,
	`position` integer NOT NULL,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`created_by` text,
	FOREIGN KEY (`prep_for_shift_type`) REFERENCES `shift_types`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `tasks_subject_kind` ON `tasks` (`subject_kind`);--> statement-breakpoint
CREATE TABLE `threshold_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`horse_id` text,
	`kind` text NOT NULL,
	`stance` text NOT NULL,
	`value_f` real,
	`metric` text NOT NULL,
	`provider` text NOT NULL,
	`valid_from` text NOT NULL,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`created_by` text,
	FOREIGN KEY (`horse_id`) REFERENCES `horses`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `threshold_versions_current` ON `threshold_versions` (`kind`,`horse_id`,`valid_from`);--> statement-breakpoint
CREATE TABLE `verification` (
	`id` text PRIMARY KEY NOT NULL,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`updated_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `verification_identifier` ON `verification` (`identifier`);--> statement-breakpoint
CREATE TABLE `volunteer_accounts` (
	`volunteer_id` text PRIMARY KEY NOT NULL,
	`claimed_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`revoked_at` integer,
	FOREIGN KEY (`volunteer_id`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `volunteer_consents` (
	`volunteer_id` text PRIMARY KEY NOT NULL,
	`consented_on` text NOT NULL,
	`parent_name` text NOT NULL,
	`recorded_by` text NOT NULL,
	`recorded_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	FOREIGN KEY (`volunteer_id`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`recorded_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `volunteer_roles` (
	`volunteer_id` text NOT NULL,
	`role` text NOT NULL,
	`granted_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`granted_by` text,
	PRIMARY KEY(`volunteer_id`, `role`),
	FOREIGN KEY (`volunteer_id`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`granted_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `volunteers` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text,
	`mobile` text,
	`sms_consent_at` integer,
	`sms_consent_recorded_by` text,
	`sms_stopped_at` integer,
	`created_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`removed_at` integer,
	`date_of_birth` text,
	`date_of_birth_provenance` text,
	`date_of_birth_recorded_by` text,
	`date_of_birth_recorded_at` integer,
	`oriented_on` text,
	`orientation_recorded_by` text,
	`orientation_recorded_at` integer,
	FOREIGN KEY (`sms_consent_recorded_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`date_of_birth_recorded_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`orientation_recorded_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "volunteers_a_credential" CHECK("volunteers"."email" is not null or "volunteers"."mobile" is not null)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `volunteers_email_live` ON `volunteers` (`email`) WHERE removed_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX `volunteers_mobile_live` ON `volunteers` (`mobile`) WHERE removed_at is null;--> statement-breakpoint
CREATE TABLE `weather_condition_resolutions` (
	`id` text PRIMARY KEY NOT NULL,
	`reading_id` text NOT NULL,
	`condition` text NOT NULL,
	`horse_id` text,
	`scope` text NOT NULL,
	`holds` integer,
	`unresolved` text,
	`metric` text NOT NULL,
	`threshold_value_f` real,
	`threshold_source` text,
	`reading_value_f` real,
	`at_hour` integer,
	FOREIGN KEY (`reading_id`) REFERENCES `weather_readings`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`horse_id`) REFERENCES `horses`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `weather_condition_resolutions_reading` ON `weather_condition_resolutions` (`reading_id`,`condition`);--> statement-breakpoint
CREATE TABLE `weather_reading_hours` (
	`id` text PRIMARY KEY NOT NULL,
	`reading_id` text NOT NULL,
	`at` integer NOT NULL,
	`day` text NOT NULL,
	`hour` integer NOT NULL,
	`air_temp_f` real,
	`apparent_temp_f` real,
	`precipitation` integer,
	FOREIGN KEY (`reading_id`) REFERENCES `weather_readings`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `weather_reading_hours_reading` ON `weather_reading_hours` (`reading_id`,`at`);--> statement-breakpoint
CREATE TABLE `weather_readings` (
	`id` text PRIMARY KEY NOT NULL,
	`day` text NOT NULL,
	`provider` text NOT NULL,
	`fell_back_from` text,
	`fell_back_because` text,
	`stale` integer DEFAULT false NOT NULL,
	`fetched_at` integer NOT NULL,
	`recorded_at` integer DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)) NOT NULL,
	`recorded_by` text,
	FOREIGN KEY (`recorded_by`) REFERENCES `volunteers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `weather_readings_day` ON `weather_readings` (`day`,`recorded_at`);