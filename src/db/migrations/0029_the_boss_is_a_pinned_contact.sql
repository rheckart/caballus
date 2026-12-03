ALTER TABLE "contacts" ADD COLUMN "pinned" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "contacts_one_pinned" ON "contacts" USING btree ("org_id") WHERE pinned;