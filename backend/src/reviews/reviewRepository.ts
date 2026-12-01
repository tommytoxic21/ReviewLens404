import { and, avg, count, desc, eq, gte, lte } from 'drizzle-orm';
import type { AuthenticationContext } from '../authentication.js';
import { requireAnalysisTargetForOwner } from '../analysisTargets/analysisTargetRepository.js';
import type { Database } from '../db/client.js';
import { reviews, type Review } from '../db/schema.js';
import type { NormalizedReview } from './reviewNormalization.js';
import {
  sourceReviewCalendarDate,
  type ReviewFilters,
} from './reviewFilters.js';

/** Load the current persisted dataset, independent of preview or ingestion limits. */
export async function listReviewsForOwnedTarget(
  db: Database,
  authenticationContext: AuthenticationContext,
  targetId: string,
  filters: ReviewFilters = {},
): Promise<Review[]> {
  await requireAnalysisTargetForOwner(db, authenticationContext, targetId);

  const dataset = await db
    .select()
    .from(reviews)
    .where(
      and(
        eq(reviews.analysisTargetId, targetId),
        filters.minRating === undefined
          ? undefined
          : gte(reviews.rating, filters.minRating),
        filters.maxRating === undefined
          ? undefined
          : lte(reviews.rating, filters.maxRating),
      ),
    )
    .orderBy(reviews.createdAt, reviews.id);

  if (filters.startDate === undefined && filters.endDate === undefined) {
    return dataset;
  }

  // reviewDate is nullable legacy text. Parse only known absolute formats in
  // memory rather than casting arbitrary strings to PostgreSQL timestamps.
  return dataset.filter((review) => {
    const date = sourceReviewCalendarDate(review.reviewDate);
    return (
      date !== null &&
      (filters.startDate === undefined || date >= filters.startDate) &&
      (filters.endDate === undefined || date <= filters.endDate)
    );
  });
}

export async function getReviewPreviewForOwnedTarget(
  db: Database,
  authenticationContext: AuthenticationContext,
  targetId: string,
  previewSize = 8,
): Promise<{
  reviews: Review[];
  reviewCount: number;
  averageRating: number | null;
}> {
  await requireAnalysisTargetForOwner(db, authenticationContext, targetId);

  const [preview, [summary]] = await Promise.all([
    db
      .select()
      .from(reviews)
      .where(eq(reviews.analysisTargetId, targetId))
      .orderBy(desc(reviews.createdAt))
      .limit(previewSize),
    db
      .select({
        reviewCount: count(),
        averageRating: avg(reviews.rating),
      })
      .from(reviews)
      .where(eq(reviews.analysisTargetId, targetId)),
  ]);

  return {
    reviews: preview,
    reviewCount: summary?.reviewCount ?? 0,
    averageRating:
      summary?.averageRating === null || summary?.averageRating === undefined
        ? null
        : Number(summary.averageRating),
  };
}

export async function persistReviewsForOwnedTarget(
  db: Database,
  authenticationContext: AuthenticationContext,
  targetId: string,
  input: readonly NormalizedReview[],
): Promise<Review[]> {
  await requireAnalysisTargetForOwner(db, authenticationContext, targetId);

  if (input.length === 0) {
    return [];
  }

  return db
    .insert(reviews)
    .values(
      input.map((review) => ({
        analysisTargetId: targetId,
        text: review.reviewText,
        rating: review.rating,
        sourceReviewId: review.sourceReviewId,
        reviewerName: review.reviewerName,
        reviewDate: review.reviewedAt?.toISOString() ?? null,
        reviewUrl: review.reviewUrl,
      })),
    )
    .onConflictDoNothing()
    .returning();
}
