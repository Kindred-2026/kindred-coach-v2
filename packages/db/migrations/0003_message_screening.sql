ALTER TABLE "messages" ADD COLUMN "screened_at" timestamp with time zone;--> statement-breakpoint
-- Messages stored before this column existed. One that already has a reply after it is
-- treated as checked: nothing recorded at the time says otherwise. One still waiting
-- for a reply is left empty and goes through the check when the conversation next moves.
UPDATE "messages" AS "m"
SET "screened_at" = "m"."created_at"
WHERE "m"."role" = 'user'
  AND EXISTS (
    SELECT 1 FROM "messages" AS "later"
    WHERE "later"."conversation_id" = "m"."conversation_id"
      AND "later"."id" > "m"."id"
      AND "later"."role" <> 'user'
  );
