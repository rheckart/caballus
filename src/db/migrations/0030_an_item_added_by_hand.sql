ALTER TABLE "items" ADD COLUMN "added_by" uuid;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_added_by_volunteers_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."volunteers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_note_is_by_hand" CHECK ("items"."note" is null or "items"."added_by" is not null);