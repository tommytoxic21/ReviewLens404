import { eq } from 'drizzle-orm';
import type { AuthenticationContext } from '../authentication.js';
import { requireAnalysisTargetForOwner } from '../analysisTargets/analysisTargetRepository.js';
import type { Database } from '../db/client.js';
import {
  ingestionAttempts,
  reviews,
  type IngestionAttempt,
  type Review,
} from '../db/schema.js';
import { reviewIdentity } from '../reviews/reviewIdentity.js';
import {
  normalizeSourceReviews,
  type NormalizedReview,
} from '../reviews/reviewNormalization.js';
import {
  type ReviewSource,
  ReviewSourceError,
} from '../reviews/reviewSource.js';
import { createIngestionAttemptForOwnedTarget } from './ingestionRepository.js';

export class IngestionError extends Error {
  readonly statusCode = 422;

  constructor(message: string) {
    super(message);
    this.name = 'IngestionError';
  }
}

export interface IngestionResult {
  attempt: IngestionAttempt;
  /** New persisted reviews on this attempt (attempt.savedCount); not all reviews. */
  updatedCount: number;
  /** Authoritative accumulated dataset after a successful transaction. */
  dataset: { reviewCount: number; averageRating: number | null };
}

function publicIngestionError(error: unknown): IngestionError {
  if (error instanceof IngestionError) return error;
  if (error instanceof ReviewSourceError)
    return new IngestionError(error.message);
  return new IngestionError(
    'Review ingestion failed. Previously saved reviews are unchanged.',
  );
}

function persistableReview(review: NormalizedReview, targetId: string) {
  return {
    analysisTargetId: targetId,
    sourceReviewId: reviewIdentity(review),
    text: review.reviewText,
    rating: review.rating,
    reviewerName: review.reviewerName,
    reviewDate: review.reviewedAt?.toISOString() ?? null,
    reviewUrl: review.reviewUrl,
  };
}

function isGeneratedIdentity(id: string | null): boolean {
  return (
    id === null || id.startsWith('fallback:') || id.startsWith('fingerprint:')
  );
}

function matchesStoredIdentity(
  stored: Review,
  candidateId: string,
  incoming: NormalizedReview,
): boolean {
  if (
    !isGeneratedIdentity(stored.sourceReviewId) ||
    !isGeneratedIdentity(candidateId)
  ) {
    return false;
  }

  const storedFingerprint = reviewIdentity({
    sourceReviewId: null,
    reviewText: stored.text,
    rating: stored.rating,
    reviewerName: stored.reviewerName,
    reviewedAt:
      stored.reviewDate && !Number.isNaN(new Date(stored.reviewDate).getTime())
        ? new Date(stored.reviewDate)
        : null,
    reviewUrl: stored.reviewUrl,
  });

  const incomingFingerprint = reviewIdentity({
    ...incoming,
    sourceReviewId: null,
  });

  return storedFingerprint === incomingFingerprint;
}

/**
 * S3-009–012. Refreshes this *owned* target by merging provider results into
 * the persisted dataset. No deletes: provider pagination may be incomplete.
 * All content changes and success-state updates commit in one transaction.
 * A failure records a failed attempt, never a partially refreshed dataset.
 */
export async function ingestReviewsForOwnedTarget(
  db: Database,
  reviewSource: ReviewSource,
  authenticationContext: AuthenticationContext,
  targetId: string,
): Promise<IngestionResult> {
  const target = await requireAnalysisTargetForOwner(
    db,
    authenticationContext,
    targetId,
  );
  const attempt = await createIngestionAttemptForOwnedTarget(
    db,
    authenticationContext,
    targetId,
  );
  let receivedCount = 0;
  let rejectedCount = 0;

  try {
    // The source receives only this target's existing provider IDs, so it can
    // page past already-seen reviews while searching for up to 10 *new* ones.
    const storedAtStart = await db
      .select()
      .from(reviews)
      .where(eq(reviews.analysisTargetId, targetId));
    const existingIds = new Set(
      storedAtStart.flatMap((review) =>
        review.sourceReviewId ? [review.sourceReviewId] : [],
      ),
    );
    const sourceReviews = await (existingIds.size
      ? reviewSource.fetchReviews(target, existingIds)
      : reviewSource.fetchReviews(target));
    receivedCount = sourceReviews.length;

    // Validate before touching the review table. Invalid source responses must
    // never replace last known-good data.
    const normalized = normalizeSourceReviews(sourceReviews);
    rejectedCount = normalized.rejectedReviewCount;
    if (
      normalized.reviews.length === 0 &&
      (sourceReviews.length > 0 || storedAtStart.length === 0)
    ) {
      throw new IngestionError(
        'No usable reviews with both review text and rating were returned. Previously saved reviews are unchanged.',
      );
    }

    // Within one provider response, use the last valid record for each stable
    // source identity. A second batch of the same reviews is idempotent.
    const distinct = new Map<string, NormalizedReview>();
    for (const review of normalized.reviews)
      distinct.set(reviewIdentity(review), review);

    const result = await db.transaction(async (tx) => {
      const currentlyStored = await tx
        .select()
        .from(reviews)
        .where(eq(reviews.analysisTargetId, targetId));
      const byId = new Map(
        currentlyStored.flatMap((row) =>
          row.sourceReviewId ? [[row.sourceReviewId, row] as const] : [],
        ),
      );
      const generatedIdRows = currentlyStored.filter((row) =>
        isGeneratedIdentity(row.sourceReviewId),
      );
      let savedCount = 0;
      let updatedCount = 0;

      for (const [id, incoming] of distinct) {
        const values = persistableReview(incoming, targetId);
        const stored =
          byId.get(id) ??
          generatedIdRows.find((row) =>
            matchesStoredIdentity(row, id, incoming),
          );
        if (stored) {
          // Don't erase existing optional metadata when a partial provider
          // response omits it. Text/rating reflect the newest returned value.
          const update = {
            sourceReviewId: id,
            text: values.text,
            rating: values.rating,
            reviewerName: values.reviewerName ?? stored.reviewerName,
            reviewDate: values.reviewDate ?? stored.reviewDate,
            reviewUrl: values.reviewUrl ?? stored.reviewUrl,
          };
          if (
            stored.sourceReviewId !== update.sourceReviewId ||
            stored.text !== update.text ||
            stored.rating !== update.rating ||
            stored.reviewerName !== update.reviewerName ||
            stored.reviewDate !== update.reviewDate ||
            stored.reviewUrl !== update.reviewUrl
          ) {
            await tx
              .update(reviews)
              .set(update)
              .where(eq(reviews.id, stored.id));
            updatedCount++;
          }
          byId.set(id, stored);
        } else {
          // The unique (target, source ID) index protects against parallel
          // refresh attempts, without creating duplicate rows.
          const created = await tx
            .insert(reviews)
            .values(values)
            .onConflictDoNothing()
            .returning({ id: reviews.id });
          savedCount += created.length;
        }
      }

      const datasetRatings = await tx
        .select({ rating: reviews.rating })
        .from(reviews)
        .where(eq(reviews.analysisTargetId, targetId));
      const reviewCount = datasetRatings.length;
      const averageRating = reviewCount
        ? datasetRatings.reduce((sum, row) => sum + row.rating, 0) / reviewCount
        : null;
      const [completed] = await tx
        .update(ingestionAttempts)
        .set({
          status: 'succeeded',
          receivedCount,
          savedCount,
          rejectedCount,
          completedAt: new Date(),
          errorMessage: null,
        })
        .where(eq(ingestionAttempts.id, attempt.id))
        .returning();
      if (!completed) throw new Error('Failed to complete ingestion attempt.');
      return {
        attempt: completed,
        updatedCount,
        dataset: { reviewCount, averageRating },
      };
    });

    return result;
  } catch (error) {
    const ingestionError = publicIngestionError(error);
    await db
      .update(ingestionAttempts)
      .set({
        status: 'failed',
        receivedCount,
        savedCount: 0,
        rejectedCount,
        completedAt: new Date(),
        errorMessage: ingestionError.message,
      })
      .where(eq(ingestionAttempts.id, attempt.id));
    throw ingestionError;
  }
}
