import type { Review } from '../db/schema.js';
import type { SupportingReviewEvidence } from './qaService.js';

// Keep historical text/metadata intact; availability is a read-time annotation.
export function annotateHistoricalReview(
  snapshot: SupportingReviewEvidence,
  targetId: string,
  currentById: Map<string, Review>,
): SupportingReviewEvidence {
  const current = currentById.get(snapshot.id);
  if (!current || snapshot.analysisTargetId !== targetId) {
    return { ...snapshot, availability: 'unavailable' };
  }
  if (
    current.text !== snapshot.text ||
    current.rating !== snapshot.rating ||
    current.reviewDate !== snapshot.reviewedAt ||
    current.reviewerName !== snapshot.reviewerName ||
    current.reviewUrl !== snapshot.reviewUrl ||
    current.sourceReviewId !== snapshot.sourceReviewId
  ) {
    return { ...snapshot, availability: 'changed' };
  }
  return snapshot;
}
