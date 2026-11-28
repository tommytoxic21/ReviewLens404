CREATE TABLE "saved_analyses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"name" text NOT NULL,
	"source_url" text NOT NULL,
	"analysis_target_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "saved_analyses_name_valid" CHECK (length(btrim("name")) > 0 AND length("name") <= 200)
);
--> statement-breakpoint
ALTER TABLE "saved_analyses" ADD CONSTRAINT "saved_analyses_analysis_target_id_analysis_targets_id_fk"
FOREIGN KEY ("analysis_target_id") REFERENCES "analysis_targets"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "saved_analyses_owner_id_idx" ON "saved_analyses" ("owner_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "saved_analyses_target_id_idx" ON "saved_analyses" ("analysis_target_id");
--> statement-breakpoint
INSERT INTO "saved_analyses" ("owner_id", "name", "source_url", "analysis_target_id", "created_at")
SELECT "owner_id", "entity_name", "source_url", "id", "created_at"
FROM "analysis_targets";
