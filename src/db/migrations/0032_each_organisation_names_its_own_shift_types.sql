CREATE TABLE "shift_types" (
	"id" text NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"position" integer NOT NULL,
	"retired_on" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	CONSTRAINT "shift_types_org_id_id_pk" PRIMARY KEY("org_id","id")
);
--> statement-breakpoint
ALTER TABLE "shift_types" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "shifts" ALTER COLUMN "shift_type" DROP NOT NULL;--> statement-breakpoint
-- Every Organisation that exists today is a rescue with the three types the
-- constant named. Their old values become their ids, so no stored reference
-- moves; positions follow the barn's day (the Board's order), which is the
-- order a Coordinator reads them in.
INSERT INTO "shift_types" ("id", "org_id", "name", "position")
SELECT t.id, o.id, t.name, t.position
FROM "orgs" o
CROSS JOIN (VALUES ('feed_am', 'Feed AM', 1), ('lunch', 'Lunch', 2), ('feed_pm', 'Feed PM', 3)) AS t(id, name, position);--> statement-breakpoint
-- A Pop-up is not a type (#135): its Shift names none.
UPDATE "shifts" SET "shift_type" = NULL WHERE "shift_type" = 'pop_up';--> statement-breakpoint
ALTER TABLE "shift_types" ADD CONSTRAINT "shift_types_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_types" ADD CONSTRAINT "shift_types_created_by_volunteers_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."volunteers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feed_schedule_versions" ADD CONSTRAINT "feed_schedule_versions_shift_type" FOREIGN KEY ("org_id","shift_type") REFERENCES "public"."shift_types"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_assigned_shift_type" FOREIGN KEY ("org_id","assigned_shift_type") REFERENCES "public"."shift_types"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_prep_for_shift_type" FOREIGN KEY ("org_id","prep_for_shift_type") REFERENCES "public"."shift_types"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_patterns" ADD CONSTRAINT "shift_patterns_shift_type" FOREIGN KEY ("org_id","shift_type") REFERENCES "public"."shift_types"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_shift_type" FOREIGN KEY ("org_id","shift_type") REFERENCES "public"."shift_types"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_assignments" ADD CONSTRAINT "task_assignments_shift_type" FOREIGN KEY ("org_id","shift_type") REFERENCES "public"."shift_types"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_prep_for_shift_type" FOREIGN KEY ("org_id","prep_for_shift_type") REFERENCES "public"."shift_types"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_pop_up_has_no_type" CHECK ("shifts"."shift_type" is not null or "shifts"."pattern_id" is null);--> statement-breakpoint
CREATE POLICY "shift_types_in_scope" ON "shift_types" AS PERMISSIVE FOR ALL TO public USING (org_id::text = current_setting('app.org_id', true)) WITH CHECK (org_id::text = current_setting('app.org_id', true));