import type { ReviewQaResult } from '../qa/openAiReviewQa.js';
import type { TemplateExecution } from '../analysisTemplates/templateExecutionService.js';
import type { SupportingReviewEvidence } from '../qa/qaService.js';
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  uniqueIndex,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

export const analysisTargets = pgTable(
  'analysis_targets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ownerId: text('owner_id').notNull(),
    entityName: text('entity_name').notNull(),
    platform: text('platform').notNull(),
    sourceUrl: text('source_url').notNull(),
    createdAt: timestamp('created_at', {
      withTimezone: true,
      mode: 'date',
    })
      .defaultNow()
      .notNull(),
  },
  (table) => [index('analysis_targets_owner_id_idx').on(table.ownerId)],
);

export const reviews = pgTable(
  'reviews',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    analysisTargetId: uuid('analysis_target_id')
      .notNull()
      .references(() => analysisTargets.id, { onDelete: 'cascade' }),
    text: text('text').notNull(),
    rating: real('rating').notNull(),
    sourceReviewId: text('source_review_id'),
    reviewerName: text('reviewer_name'),
    reviewDate: text('review_date'),
    reviewUrl: text('review_url'),
    sourceMetadata: jsonb('source_metadata').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', {
      withTimezone: true,
      mode: 'date',
    })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('reviews_analysis_target_id_idx').on(table.analysisTargetId),
    uniqueIndex('reviews_target_source_review_id_unique')
      .on(table.analysisTargetId, table.sourceReviewId)
      .where(sql`${table.sourceReviewId} IS NOT NULL`),
    check('reviews_rating_range', sql`${table.rating} BETWEEN 1 AND 5`),
    check('reviews_text_not_empty', sql`length(btrim(${table.text})) > 0`),
  ],
);

export const ingestionAttempts = pgTable(
  'ingestion_attempts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    analysisTargetId: uuid('analysis_target_id')
      .notNull()
      .references(() => analysisTargets.id, { onDelete: 'cascade' }),
    status: text('status')
      .$type<'processing' | 'succeeded' | 'failed'>()
      .default('processing')
      .notNull(),
    receivedCount: integer('received_count').default(0).notNull(),
    savedCount: integer('saved_count').default(0).notNull(),
    rejectedCount: integer('rejected_count').default(0).notNull(),
    errorMessage: text('error_message'),
    startedAt: timestamp('started_at', {
      withTimezone: true,
      mode: 'date',
    })
      .defaultNow()
      .notNull(),
    completedAt: timestamp('completed_at', {
      withTimezone: true,
      mode: 'date',
    }),
  },
  (table) => [
    index('ingestion_attempts_target_id_idx').on(table.analysisTargetId),
    check(
      'ingestion_attempts_valid_status',
      sql`${table.status} IN ('processing', 'succeeded', 'failed')`,
    ),
    check(
      'ingestion_attempts_nonnegative_counts',
      sql`${table.receivedCount} >= 0
        AND ${table.savedCount} >= 0
        AND ${table.rejectedCount} >= 0`,
    ),
  ],
);

export const savedAnalyses = pgTable(
  'saved_analyses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ownerId: text('owner_id').notNull(),
    name: text('name').notNull(),
    sourceUrl: text('source_url').notNull(),
    analysisTargetId: uuid('analysis_target_id')
      .notNull()
      .references(() => analysisTargets.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', {
      withTimezone: true,
      mode: 'date',
    })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('saved_analyses_owner_id_idx').on(table.ownerId),
    index('saved_analyses_target_id_idx').on(table.analysisTargetId),
    check(
      'saved_analyses_name_valid',
      sql`length(btrim(${table.name})) > 0 AND length(${table.name}) <= 200`,
    ),
  ],
);

export const qaHistory = pgTable(
  'qa_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    analysisTargetId: uuid('analysis_target_id')
      .notNull()
      .references(() => analysisTargets.id, { onDelete: 'cascade' }),
    question: text('question').notNull(),
    response: jsonb('response')
      .$type<
        ReviewQaResult & {
          reviewsUsed: number;
          totalReviews: number;
          supportingReviews?: SupportingReviewEvidence[];
          evidence?: {
            id: string;
            rating: number;
            text: string;
            reviewedAt: string | null;
            // Optional for history saved before S3-013. New responses always
            // include these persisted identity/metadata fields (nullable where absent).
            analysisTargetId?: string;
            sourceReviewId?: string | null;
            reviewerName?: string | null;
            reviewUrl?: string | null;
          }[];
        }
      >()
      .notNull(),
    createdAt: timestamp('created_at', {
      withTimezone: true,
      mode: 'date',
    })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('qa_history_target_created_at_idx').on(
      table.analysisTargetId,
      table.createdAt,
    ),
    check(
      'qa_history_question_valid',
      sql`length(btrim(${table.question})) BETWEEN 1 AND 500`,
    ),
  ],
);

// A bounded array keeps question order and makes edits atomic without child rows.
export const analysisTemplates = pgTable(
  'analysis_templates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ownerId: text('owner_id').notNull(),
    name: text('name').notNull(),
    questions: text('questions').array().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('analysis_templates_owner_id_idx').on(table.ownerId),
    check(
      'analysis_templates_name_valid',
      sql`length(${table.name}) BETWEEN 1 AND 200 AND ${table.name} ~ '[^[:space:]]'`,
    ),
    check(
      'analysis_templates_questions_shape',
      sql`cardinality(${table.questions}) BETWEEN 1 AND 5
        AND array_ndims(${table.questions}) = 1
        AND array_lower(${table.questions}, 1) = 1`,
    ),
    // Check each possible position, including null elements, at the DB boundary.
    ...[1, 2, 3, 4, 5].map((position) =>
      check(
        `analysis_templates_question_${position}_valid`,
        sql`cardinality(${table.questions}) < ${sql.raw(String(position))} OR
          (${table.questions}[${sql.raw(String(position))}] IS NOT NULL
          AND length(${table.questions}[${sql.raw(String(position))}]) BETWEEN 1 AND 500
          AND ${table.questions}[${sql.raw(String(position))}] ~ '[^[:space:]]')`,
      ),
    ),
  ],
);

export const templateRuns = pgTable(
  'template_runs',
  {
    id: uuid('id').primaryKey(),
    ownerId: text('owner_id').notNull(),
    analysisTargetId: uuid('analysis_target_id')
      .notNull()
      .references(() => analysisTargets.id, { onDelete: 'cascade' }),
    execution: jsonb('execution').$type<TemplateExecution>().notNull(),
    completedAt: timestamp('completed_at', {
      withTimezone: true,
      mode: 'date',
    }).notNull(),
    // Null means generated on the server but not yet added to saved results.
    savedAt: timestamp('saved_at', { withTimezone: true, mode: 'date' }),
  },
  (table) => [
    index('template_runs_owner_target_completed_idx').on(
      table.ownerId,
      table.analysisTargetId,
      table.completedAt,
    ),
    check(
      'template_runs_execution_valid',
      sql`coalesce(
      jsonb_typeof(${table.execution}) = 'object'
      AND ${table.execution}->>'id' = ${table.id}::text
      AND ${table.execution}->>'analysisTargetId' = ${table.analysisTargetId}::text
      AND ${table.execution}->>'status' IN ('completed', 'partial_failure', 'failed'), false)`,
    ),
  ],
);

export type TemplateRun = typeof templateRuns.$inferSelect;
export type AnalysisTemplate = typeof analysisTemplates.$inferSelect;
export type AnalysisTarget = typeof analysisTargets.$inferSelect;
export type Review = typeof reviews.$inferSelect;
export type IngestionAttempt = typeof ingestionAttempts.$inferSelect;
export type SavedAnalysis = typeof savedAnalyses.$inferSelect;
export type QaHistory = typeof qaHistory.$inferSelect;
