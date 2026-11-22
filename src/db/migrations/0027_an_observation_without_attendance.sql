ALTER TABLE "observations" ALTER COLUMN "attendance_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "observations" ADD COLUMN "shift_id" uuid;--> statement-breakpoint
ALTER TABLE "observations" ADD CONSTRAINT "observations_shift_id_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."shifts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "observations_shift" ON "observations" USING btree ("org_id","shift_id");--> statement-breakpoint
ALTER TABLE "observations" ADD CONSTRAINT "observations_one_anchor" CHECK (("observations"."attendance_id" is null) <> ("observations"."shift_id" is null));