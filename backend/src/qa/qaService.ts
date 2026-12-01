import type { AuthenticationContext } from '../authentication.js';
import type { Database } from '../db/client.js';
import {
  buildReviewContext,
  type ReviewContext,
  type ReviewEvidence,
} from './reviewContext.js';
import {
  MAX_SUPPORTING_REVIEWS,
  type ReviewQaModel,
  type ReviewQaResult,
} from './openAiReviewQa.js';
import { listReviewsForOwnedTarget } from '../reviews/reviewRepository.js';
import { saveQaHistoryForOwnedTarget } from './qaHistoryRepository.js';

export interface SupportingReviewEvidence extends ReviewEvidence {
  analysisTargetId: string;
  sourceReviewId: string | null;
  reviewerName: string | null;
  reviewUrl: string | null;
  availability?: 'changed' | 'unavailable';
}

export type ReviewQaResponse = ReviewQaResult & {
  reviewsUsed: number;
  totalReviews: number;
  evidence: SupportingReviewEvidence[];
  supportingReviews: SupportingReviewEvidence[];
};

export class ReviewQaError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = 'ReviewQaError';
  }
}

export async function answerQuestionForTarget(
  db: Database,
  authentication: AuthenticationContext,
  targetId: string,
  question: string,
  model?: ReviewQaModel,
): Promise<ReviewQaResponse> {
  const context = await buildReviewContext(db, authentication, targetId);
  const response = await answerQuestionWithContext(
    db,
    authentication,
    context,
    question,
    model,
  );
  await saveQaHistoryForOwnedTarget(
    db,
    authentication,
    targetId,
    question,
    response,
  );
  return response;
}

// Shared grounded answer path. Callers build this context server-side after
// checking ownership. This function never writes Q&A history or review data.
export async function answerQuestionWithContext(
  db: Database,
  authentication: AuthenticationContext,
  context: ReviewContext,
  question: string,
  model?: ReviewQaModel,
): Promise<ReviewQaResponse> {
  const targetId = context.targetId;

  if (context.reviews.length === 0) {
    throw new ReviewQaError(
      'No reviews are available for this target. Ingest reviews before asking a question.',
      409,
    );
  }

  if (!model) {
    throw new ReviewQaError('Review Q&A is not configured on the server.', 503);
  }

  const answer = await model.answer(question, context);

  const evidence: SupportingReviewEvidence[] = [];
  const supportingReviews: SupportingReviewEvidence[] = [];
  if (answer.status === 'answered') {
    // Recheck ownership and current persistence after the provider call. IDs
    // must also have been in the bounded context the model actually analyzed.
    const storedReviews = await listReviewsForOwnedTarget(
      db,
      authentication,
      targetId,
    );
    const storedById = new Map(
      storedReviews.map((review) => [review.id, review]),
    );
    const contextById = new Map(
      context.reviews.map((review) => [review.id, review]),
    );
    for (const id of new Set(answer.supportingReviewIds)) {
      const stored = storedById.get(id);
      const supplied = contextById.get(id);
      if (!stored || !supplied) continue;
      const text = stored.text.trim().slice(0, supplied.text.length);
      // Do not attach changed text to an answer about an older excerpt.
      if (text !== supplied.text) continue;
      const snapshot: SupportingReviewEvidence = {
        id: stored.id,
        analysisTargetId: stored.analysisTargetId,
        text: stored.text,
        rating: stored.rating,
        reviewedAt: stored.reviewDate,
        sourceReviewId: stored.sourceReviewId,
        reviewerName: stored.reviewerName,
        reviewUrl: stored.reviewUrl,
      };
      supportingReviews.push(snapshot);
      if (evidence.length < MAX_SUPPORTING_REVIEWS) {
        evidence.push({ ...snapshot, text });
      }
    }

    if (evidence.length === 0) {
      throw new ReviewQaError(
        'The AI service did not return verifiable supporting reviews. Please try again.',
        502,
      );
    }
  }

  const response: ReviewQaResponse = {
    status: answer.status,
    answer: answer.answer,
    reviewsUsed: context.reviews.length,
    totalReviews: context.totalReviewCount,
    evidence,
    supportingReviews,
  };

  return response;
}
