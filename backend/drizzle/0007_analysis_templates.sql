CREATE TABLE "analysis_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"name" text NOT NULL,
	"questions" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "analysis_templates_name_valid" CHECK (length("analysis_templates"."name") BETWEEN 1 AND 200 AND "analysis_templates"."name" ~ '[^[:space:]]'),
	CONSTRAINT "analysis_templates_questions_shape" CHECK (cardinality("analysis_templates"."questions") BETWEEN 1 AND 5
        AND array_ndims("analysis_templates"."questions") = 1
        AND array_lower("analysis_templates"."questions", 1) = 1),
	CONSTRAINT "analysis_templates_question_1_valid" CHECK (cardinality("analysis_templates"."questions") < 1 OR
          ("analysis_templates"."questions"[1] IS NOT NULL
          AND length("analysis_templates"."questions"[1]) BETWEEN 1 AND 500
          AND "analysis_templates"."questions"[1] ~ '[^[:space:]]')),
	CONSTRAINT "analysis_templates_question_2_valid" CHECK (cardinality("analysis_templates"."questions") < 2 OR
          ("analysis_templates"."questions"[2] IS NOT NULL
          AND length("analysis_templates"."questions"[2]) BETWEEN 1 AND 500
          AND "analysis_templates"."questions"[2] ~ '[^[:space:]]')),
	CONSTRAINT "analysis_templates_question_3_valid" CHECK (cardinality("analysis_templates"."questions") < 3 OR
          ("analysis_templates"."questions"[3] IS NOT NULL
          AND length("analysis_templates"."questions"[3]) BETWEEN 1 AND 500
          AND "analysis_templates"."questions"[3] ~ '[^[:space:]]')),
	CONSTRAINT "analysis_templates_question_4_valid" CHECK (cardinality("analysis_templates"."questions") < 4 OR
          ("analysis_templates"."questions"[4] IS NOT NULL
          AND length("analysis_templates"."questions"[4]) BETWEEN 1 AND 500
          AND "analysis_templates"."questions"[4] ~ '[^[:space:]]')),
	CONSTRAINT "analysis_templates_question_5_valid" CHECK (cardinality("analysis_templates"."questions") < 5 OR
          ("analysis_templates"."questions"[5] IS NOT NULL
          AND length("analysis_templates"."questions"[5]) BETWEEN 1 AND 500
          AND "analysis_templates"."questions"[5] ~ '[^[:space:]]'))
);
--> statement-breakpoint
CREATE INDEX "analysis_templates_owner_id_idx" ON "analysis_templates" USING btree ("owner_id");