import { describe, expect, it } from 'vitest';
import { reviewIdentity } from './reviewIdentity.js';

const review = {
  sourceReviewId: null,
  reviewText: 'Very good service.',
  rating: 5,
  reviewerName: 'Ada',
  reviewedAt: new Date('2026-11-01T00:00:00.000Z'),
  reviewUrl: null,
};

describe('S3-011 stable review identity', () => {
  it('always uses a provider identity when supplied', () => {
    expect(reviewIdentity({ ...review, sourceReviewId: ' review-123 ' })).toBe(
      'review-123',
    );
  });

  it('generates a deterministic fallback for reviews without source IDs', () => {
    const first = reviewIdentity(review);
    expect(first).toMatch(/^fallback:[a-f0-9]{64}$/);
    expect(
      reviewIdentity({ ...review, reviewText: '  VERY  GOOD   service.  ' }),
    ).toBe(first);
    expect(reviewIdentity({ ...review, rating: 4 })).not.toBe(first);
    expect(
      reviewIdentity({ ...review, reviewerName: 'Someone else' }),
    ).not.toBe(first);
  });
});
