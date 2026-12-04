ALTER TABLE "orgs" ADD COLUMN "setup_dismissed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN "setup_dismissed_by" uuid;--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN "setup_skipped_steps" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "orgs" ADD CONSTRAINT "orgs_setup_dismissed_by_volunteers_id_fk" FOREIGN KEY ("setup_dismissed_by") REFERENCES "public"."volunteers"("id") ON DELETE no action ON UPDATE no action;
