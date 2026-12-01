import { createHash } from 'node:crypto';
import type { NormalizedReview } from './reviewNormalization.js';

/**
 * Stable identity for a provider that does not supply a source review ID.
 * Prefer a source review ID whenever one exists. When none exists, the
 * combination of normalized review attributes is the documented fallback.
 * A provider-less identity cannot reliably recognize edits that change all
 * identifying attributes; this is a limitation of the source data.
 */
export function reviewIdentity(review: NormalizedReview): string {
  const suppliedId = review.sourceReviewId?.trim();
  if (suppliedId) return suppliedId;

  const canonical = JSON.stringify([
    review.reviewText.trim().replace(/\s+/g, ' ').toLowerCase(),
    review.rating,
    review.reviewerName?.trim().toLowerCase() ?? null,
    review.reviewedAt?.toISOString() ?? null,
    review.reviewUrl ?? null,
  ]);

  return `fallback:${createHash('sha256').update(canonical).digest('hex')}`;
}
