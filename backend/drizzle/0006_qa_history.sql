CREATE TABLE "qa_history" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "analysis_target_id" uuid NOT NULL,
    "question" text NOT NULL,
    "response" jsonb NOT NULL,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "qa_history_question_valid"
        CHECK (length(btrim("qa_history"."question")) BETWEEN 1 AND 500)
);
--> statement-breakpoint
ALTER TABLE "qa_history"
ADD CONSTRAINT "qa_history_analysis_target_id_analysis_targets_id_fk"
FOREIGN KEY ("analysis_target_id")
REFERENCES "public"."analysis_targets"("id")
ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "qa_history_target_created_at_idx"
ON "qa_history" USING btree ("analysis_target_id", "created_at");
