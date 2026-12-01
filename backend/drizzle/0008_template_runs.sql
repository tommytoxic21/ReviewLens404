CREATE TABLE "template_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"analysis_target_id" uuid NOT NULL,
	"execution" jsonb NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	"saved_at" timestamp with time zone,
	CONSTRAINT "template_runs_execution_valid" CHECK (coalesce(
      jsonb_typeof("template_runs"."execution") = 'object'
      AND "template_runs"."execution"->>'id' = "template_runs"."id"::text
      AND "template_runs"."execution"->>'analysisTargetId' = "template_runs"."analysis_target_id"::text
      AND "template_runs"."execution"->>'status' IN ('completed', 'partial_failure', 'failed'), false))
);
--> statement-breakpoint
ALTER TABLE "template_runs" ADD CONSTRAINT "template_runs_analysis_target_id_analysis_targets_id_fk" FOREIGN KEY ("analysis_target_id") REFERENCES "public"."analysis_targets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "template_runs_owner_target_completed_idx" ON "template_runs" USING btree ("owner_id","analysis_target_id","completed_at");