import { asc, eq } from 'drizzle-orm';
import type { AuthenticationContext } from '../authentication.js';
import type { Database } from '../db/client.js';
import { qaHistory, type QaHistory } from '../db/schema.js';
import { listReviewsForOwnedTarget } from '../reviews/reviewRepository.js';
import { requireAnalysisTargetForOwner } from '../analysisTargets/analysisTargetRepository.js';

export async function saveQaHistoryForOwnedTarget(
  db: Database,
  authentication: AuthenticationContext,
  targetId: string,
  question: string,
  response: QaHistory['response'],
): Promise<QaHistory> {
  const target = await requireAnalysisTargetForOwner(
    db,
    authentication,
    targetId,
  );

  const [saved] = await db
    .insert(qaHistory)
    .values({
      analysisTargetId: target.id,
      question,
      response,
    })
    .returning();

  if (!saved) {
    throw new Error('Failed to save Q&A history.');
  }

  return saved;
}

export async function listQaHistoryForOwnedTarget(
  db: Database,
  authentication: AuthenticationContext,
  targetId: string,
): Promise<QaHistory[]> {
  const target = await requireAnalysisTargetForOwner(
    db,
    authentication,
    targetId,
  );

  const history = await db
    .select()
    .from(qaHistory)
    .where(eq(qaHistory.analysisTargetId, target.id))
    .orderBy(asc(qaHistory.createdAt), asc(qaHistory.id));

  if (!history.some((entry) => entry.response.supportingReviews?.length)) {
    return history;
  }
  // One owned-dataset read for the entire history. Preserve answer-time
  // snapshots; never silently replace them with newly ingested review text.
  const currentReviews = await listReviewsForOwnedTarget(
    db,
    authentication,
    target.id,
  );
  const currentById = new Map(
    currentReviews.map((review) => [review.id, review]),
  );
  return history.map((entry) => ({
    ...entry,
    response: {
      ...entry.response,
      ...(entry.response.supportingReviews && {
        supportingReviews: entry.response.supportingReviews.map((snapshot) => {
          const current = currentById.get(snapshot.id);
          if (!current || snapshot.analysisTargetId !== target.id) {
            return { ...snapshot, availability: 'unavailable' as const };
          }
          if (
            current.text !== snapshot.text ||
            current.rating !== snapshot.rating ||
            current.reviewDate !== snapshot.reviewedAt ||
            current.reviewerName !== snapshot.reviewerName ||
            current.reviewUrl !== snapshot.reviewUrl ||
            current.sourceReviewId !== snapshot.sourceReviewId
          ) {
            return { ...snapshot, availability: 'changed' as const };
          }
          return snapshot;
        }),
      }),
    },
  }));
}

export async function clearQaHistoryForOwnedTarget(
  db: Database,
  authentication: AuthenticationContext,
  targetId: string,
): Promise<void> {
  const target = await requireAnalysisTargetForOwner(
    db,
    authentication,
    targetId,
  );

  await db.delete(qaHistory).where(eq(qaHistory.analysisTargetId, target.id));
}
