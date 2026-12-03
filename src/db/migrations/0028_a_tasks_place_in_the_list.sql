-- A Task's place in the list (#136, ADR 0031). Existing Tasks are numbered in
-- the order `/tasks` already listed them — creation, then id — so nothing moves.
ALTER TABLE "tasks" ADD COLUMN "position" integer;--> statement-breakpoint
UPDATE "tasks" SET "position" = "numbered"."position"
FROM (
  SELECT "id", row_number() OVER (PARTITION BY "org_id" ORDER BY "created_at", "id") AS "position"
  FROM "tasks"
) AS "numbered"
WHERE "tasks"."id" = "numbered"."id";--> statement-breakpoint
ALTER TABLE "tasks" ALTER COLUMN "position" SET NOT NULL;
