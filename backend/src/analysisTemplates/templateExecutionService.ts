import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { AuthenticationContext } from '../authentication.js';
import type { Database } from '../db/client.js';
import { ingestionAttempts } from '../db/schema.js';
import { requireAnalysisTemplateForOwner } from './analysisTemplateRepository.js';
import { buildReviewContext } from '../qa/reviewContext.js';
import {
  answerQuestionWithContext,
  ReviewQaError,
  type ReviewQaResponse,
} from '../qa/qaService.js';
import type { ReviewQaModel } from '../qa/openAiReviewQa.js';

export type TemplateQuestionResult = {
  position: number;
  question: string;
} & (
  | { status: 'answered' | 'insufficient_evidence'; response: ReviewQaResponse }
  | { status: 'failed'; error: { code: 'QUESTION_FAILED'; message: string } }
);

// Serializable snapshots, ready for a future execution-history record. No run
// or question results are persisted in S3-022.
export interface TemplateExecution {
  id: string;
  template: {
    id: string;
    name: string;
    questions: string[];
    updatedAt: string;
  };
  analysisTargetId: string;
  dataset: { totalReviews: number; reviewsUsed: number };
  startedAt: string;
  completedAt: string;
  status: 'completed' | 'partial_failure' | 'failed';
  results: TemplateQuestionResult[];
}

export async function executeAnalysisTemplate(
  db: Database,
  authentication: AuthenticationContext,
  templateId: string,
  targetId: string,
  model?: ReviewQaModel,
): Promise<TemplateExecution> {
  const template = await requireAnalysisTemplateForOwner(
    db,
    authentication,
    templateId,
  );
  // buildReviewContext checks target ownership and loads only its saved reviews.
  // Capture once so all questions analyze the same bounded review excerpts.
  const context = await buildReviewContext(db, authentication, targetId);
  const [successfulIngestion] = await db
    .select({ id: ingestionAttempts.id })
    .from(ingestionAttempts)
    .where(
      and(
        eq(ingestionAttempts.analysisTargetId, targetId),
        eq(ingestionAttempts.status, 'succeeded'),
      ),
    )
    .limit(1);
  if (!successfulIngestion || context.reviews.length === 0) {
    throw new ReviewQaError(
      'Successfully ingest reviews for this analysis before running a template.',
      409,
    );
  }
  if (!model)
    throw new ReviewQaError('Review Q&A is not configured on the server.', 503);

  const startedAt = new Date().toISOString();
  const results: TemplateQuestionResult[] = [];
  for (const [index, question] of template.questions.entries()) {
    try {
      const response = await answerQuestionWithContext(
        db,
        authentication,
        context,
        question,
        model,
      );
      results.push({
        position: index + 1,
        question,
        status: response.status,
        response,
      });
    } catch {
      // Provider/DB exceptions can contain secrets or internal details. A failed
      // question must not prevent later questions or expose the raw exception.
      results.push({
        position: index + 1,
        question,
        status: 'failed',
        error: {
          code: 'QUESTION_FAILED',
          message:
            'This question could not be answered. Please try running the template again.',
        },
      });
    }
  }
  const failureCount = results.filter(
    (result) => result.status === 'failed',
  ).length;
  return {
    id: randomUUID(),
    template: {
      id: template.id,
      name: template.name,
      questions: template.questions,
      updatedAt: template.updatedAt.toISOString(),
    },
    analysisTargetId: context.targetId,
    dataset: {
      totalReviews: context.totalReviewCount,
      reviewsUsed: context.reviews.length,
    },
    startedAt,
    completedAt: new Date().toISOString(),
    status:
      failureCount === 0
        ? 'completed'
        : failureCount === results.length
          ? 'failed'
          : 'partial_failure',
    results,
  };
}
