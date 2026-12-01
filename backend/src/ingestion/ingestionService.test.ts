import 'dotenv/config';
import { resolve } from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  createAnalysisTarget,
  AnalysisTargetAccessError,
} from '../analysisTargets/analysisTargetRepository.js';
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from '../db/client.js';
import { analysisTargets } from '../db/schema.js';
import {
  listReviewsForOwnedTarget,
  persistReviewsForOwnedTarget,
} from '../reviews/reviewRepository.js';
import { ReviewSourceError } from '../reviews/reviewSource.js';
import { getLatestIngestionAttemptForOwnedTarget } from './ingestionRepository.js';
import {
  ingestReviewsForOwnedTarget,
  IngestionError,
} from './ingestionService.js';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

if (!testDatabaseUrl) {
  throw new Error('TEST_DATABASE_URL is required to run ingestion tests.');
}

if (testDatabaseUrl === process.env.DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must use a separate test database.');
}

describe('review ingestion ownership and result state', () => {
  let connection: DatabaseConnection;

  beforeAll(async () => {
    connection = createDatabaseConnection(testDatabaseUrl);
    await migrate(connection.db, {
      migrationsFolder: resolve(process.cwd(), 'drizzle'),
    });
  });

  beforeEach(async () => {
    await connection.db.delete(analysisTargets);
  });

  afterAll(async () => {
    await connection.db.delete(analysisTargets);
    await connection.close();
  });

  it('persists valid reviews under the owned target and records success', async () => {
    const owner = { userId: 'user_owner_a' };
    const target = await createAnalysisTarget(connection.db, owner, {
      entityName: 'ReviewLens Coffee',
      platform: 'google',
      sourceUrl: 'https://www.google.com/maps/place/ReviewLens+Coffee',
    });
    const reviewSource = {
      fetchReviews: vi.fn().mockResolvedValue([
        {
          sourceReviewId: 'review-1',
          reviewText: 'Excellent coffee.',
          rating: 5,
          reviewerName: 'Ada',
        },
        { sourceReviewId: 'review-invalid', reviewText: '', rating: 4 },
      ]),
    };

    const result = await ingestReviewsForOwnedTarget(
      connection.db,
      reviewSource,
      owner,
      target.id,
    );
    const persistedReviews = await listReviewsForOwnedTarget(
      connection.db,
      owner,
      target.id,
    );

    expect(reviewSource.fetchReviews).toHaveBeenCalledWith(target);
    expect(result.attempt).toMatchObject({
      analysisTargetId: target.id,
      status: 'succeeded',
      receivedCount: 2,
      savedCount: 1,
      rejectedCount: 1,
      errorMessage: null,
    });
    expect(persistedReviews).toHaveLength(1);
    expect(persistedReviews[0]).toMatchObject({
      analysisTargetId: target.id,
      text: 'Excellent coffee.',
      rating: 5,
      reviewerName: 'Ada',
    });
  });

  it('passes previously stored review IDs to the source on the next import', async () => {
    const owner = { userId: 'user_owner_a' };
    const target = await createAnalysisTarget(connection.db, owner, {
      entityName: 'Repeated Import Coffee',
      platform: 'google',
      sourceUrl: 'https://www.google.com/maps/place/Repeated+Import+Coffee',
    });
    const reviewSource = {
      fetchReviews: vi
        .fn()
        .mockResolvedValueOnce([
          {
            sourceReviewId: 'review-1',
            reviewText: 'First review.',
            rating: 5,
          },
        ])
        .mockResolvedValueOnce([
          {
            sourceReviewId: 'review-2',
            reviewText: 'Second review.',
            rating: 4,
          },
        ]),
    };

    await ingestReviewsForOwnedTarget(
      connection.db,
      reviewSource,
      owner,
      target.id,
    );
    const result = await ingestReviewsForOwnedTarget(
      connection.db,
      reviewSource,
      owner,
      target.id,
    );
    const persisted = await listReviewsForOwnedTarget(
      connection.db,
      owner,
      target.id,
    );

    expect(result.attempt.savedCount).toBe(1);
    expect(reviewSource.fetchReviews).toHaveBeenNthCalledWith(1, target);
    expect(reviewSource.fetchReviews).toHaveBeenNthCalledWith(
      2,
      target,
      new Set(['review-1']),
    );
    expect(persisted.map((review) => review.sourceReviewId).sort()).toEqual([
      'review-1',
      'review-2',
    ]);
  });

  it('records a successful zero-review import when no more reviews remain', async () => {
    const owner = { userId: 'user_owner_a' };
    const target = await createAnalysisTarget(connection.db, owner, {
      entityName: 'Exhausted Coffee',
      platform: 'google',
      sourceUrl: 'https://www.google.com/maps/place/Exhausted+Coffee',
    });
    const reviewSource = {
      fetchReviews: vi
        .fn()
        .mockResolvedValueOnce([
          {
            sourceReviewId: 'review-1',
            reviewText: 'Existing review.',
            rating: 5,
          },
        ])
        .mockResolvedValueOnce([]),
    };

    await ingestReviewsForOwnedTarget(
      connection.db,
      reviewSource,
      owner,
      target.id,
    );
    const result = await ingestReviewsForOwnedTarget(
      connection.db,
      reviewSource,
      owner,
      target.id,
    );

    expect(result.attempt).toMatchObject({
      status: 'succeeded',
      savedCount: 0,
      receivedCount: 0,
      rejectedCount: 0,
    });
    expect(
      await listReviewsForOwnedTarget(connection.db, owner, target.id),
    ).toHaveLength(1);
  });

  it('S3-009/010: refresh merges new and updated reviews while keeping missing earlier reviews', async () => {
    const owner = { userId: 'refresh_owner' };
    const target = await createAnalysisTarget(connection.db, owner, {
      entityName: 'Refreshable Cafe',
      platform: 'google',
      sourceUrl: 'https://www.google.com/maps/place/Refreshable+Cafe',
    });
    const source = {
      fetchReviews: vi
        .fn()
        .mockResolvedValueOnce([
          { sourceReviewId: 'old-a', reviewText: 'Good coffee.', rating: 4 },
          { sourceReviewId: 'old-b', reviewText: 'Good food.', rating: 5 },
        ])
        .mockResolvedValueOnce([
          {
            sourceReviewId: 'old-a',
            reviewText: 'Excellent coffee now.',
            rating: 5,
          },
          {
            sourceReviewId: 'new-c',
            reviewText: 'New outdoor seating.',
            rating: 3,
          },
          // A duplicate returned twice in the same partial provider batch.
          {
            sourceReviewId: 'new-c',
            reviewText: 'New outdoor seating.',
            rating: 3,
          },
        ]),
    };
    await ingestReviewsForOwnedTarget(connection.db, source, owner, target.id);
    const first = await listReviewsForOwnedTarget(
      connection.db,
      owner,
      target.id,
    );
    const firstA = first.find((row) => row.sourceReviewId === 'old-a');
    const refreshed = await ingestReviewsForOwnedTarget(
      connection.db,
      source,
      owner,
      target.id,
    );
    const current = await listReviewsForOwnedTarget(
      connection.db,
      owner,
      target.id,
    );

    expect(refreshed.attempt).toMatchObject({
      status: 'succeeded',
      savedCount: 1,
      receivedCount: 3,
    });
    expect(refreshed.updatedCount).toBe(1);
    expect(refreshed.dataset.reviewCount).toBe(3);
    expect(refreshed.dataset.averageRating).toBeCloseTo(13 / 3);
    expect(current).toHaveLength(3);
    expect(current.find((row) => row.sourceReviewId === 'old-a')).toMatchObject(
      {
        id: firstA?.id,
        text: 'Excellent coffee now.',
        rating: 5,
      },
    );
    expect(current.find((row) => row.sourceReviewId === 'old-b')).toMatchObject(
      {
        text: 'Good food.',
        rating: 5,
      },
    );
    expect(source.fetchReviews).toHaveBeenNthCalledWith(
      2,
      target,
      new Set(['old-a', 'old-b']),
    );
  });

  it('S3-011: deduplicates repeated ID-less reviews on every refresh', async () => {
    const owner = { userId: 'fallback_owner' };
    const target = await createAnalysisTarget(connection.db, owner, {
      entityName: 'Identityless Cafe',
      platform: 'google',
      sourceUrl: 'https://www.google.com/maps/place/Identityless+Cafe',
    });
    const withoutId = {
      reviewText: 'A welcoming place.',
      rating: 4,
      reviewerName: 'Sam',
    };
    const source = {
      fetchReviews: vi.fn().mockResolvedValue([withoutId, withoutId]),
    };
    const first = await ingestReviewsForOwnedTarget(
      connection.db,
      source,
      owner,
      target.id,
    );
    const second = await ingestReviewsForOwnedTarget(
      connection.db,
      source,
      owner,
      target.id,
    );
    const saved = await listReviewsForOwnedTarget(
      connection.db,
      owner,
      target.id,
    );
    expect(first.attempt.savedCount).toBe(1);
    expect(second.attempt.savedCount).toBe(0);
    expect(second.updatedCount).toBe(0);
    expect(second.dataset.reviewCount).toBe(1);
    expect(saved).toHaveLength(1);
    expect(saved[0]?.sourceReviewId).toMatch(/^fallback:/);
  });

  it('S3-012: failed refresh records failure and leaves all last known-good rows unchanged', async () => {
    const owner = { userId: 'last_good_owner' };
    const target = await createAnalysisTarget(connection.db, owner, {
      entityName: 'Stable Cafe',
      platform: 'google',
      sourceUrl: 'https://www.google.com/maps/place/Stable+Cafe',
    });
    const source = {
      fetchReviews: vi
        .fn()
        .mockResolvedValueOnce([
          {
            sourceReviewId: 'one',
            reviewText: 'Preserve this review.',
            rating: 4,
          },
        ])
        .mockRejectedValueOnce(new ReviewSourceError('Provider unavailable.'))
        .mockResolvedValueOnce([
          { sourceReviewId: 'invalid', reviewText: '', rating: 2 },
        ]),
    };
    await ingestReviewsForOwnedTarget(connection.db, source, owner, target.id);
    const snapshot = await listReviewsForOwnedTarget(
      connection.db,
      owner,
      target.id,
    );
    await expect(
      ingestReviewsForOwnedTarget(connection.db, source, owner, target.id),
    ).rejects.toThrow('Provider unavailable.');
    expect(
      (
        await getLatestIngestionAttemptForOwnedTarget(
          connection.db,
          owner,
          target.id,
        )
      )?.status,
    ).toBe('failed');
    expect(
      await listReviewsForOwnedTarget(connection.db, owner, target.id),
    ).toEqual(snapshot);
    await expect(
      ingestReviewsForOwnedTarget(connection.db, source, owner, target.id),
    ).rejects.toBeInstanceOf(IngestionError);
    expect(
      await listReviewsForOwnedTarget(connection.db, owner, target.id),
    ).toEqual(snapshot);
    expect(
      (
        await getLatestIngestionAttemptForOwnedTarget(
          connection.db,
          owner,
          target.id,
        )
      )?.status,
    ).toBe('failed');
  });

  it('denies cross-user review reads and ingestion before calling the source', async () => {
    const ownerA = { userId: 'user_owner_a' };
    const ownerB = { userId: 'user_owner_b' };
    const target = await createAnalysisTarget(connection.db, ownerA, {
      entityName: 'Owner A Restaurant',
      platform: 'google',
      sourceUrl: 'https://www.google.com/maps/place/Owner+A+Restaurant',
    });
    const reviewSource = { fetchReviews: vi.fn() };

    await expect(
      listReviewsForOwnedTarget(connection.db, ownerB, target.id),
    ).rejects.toBeInstanceOf(AnalysisTargetAccessError);
    await expect(
      persistReviewsForOwnedTarget(connection.db, ownerB, target.id, [
        {
          sourceReviewId: 'fabricated-review',
          reviewText: 'This must not be persisted.',
          rating: 5,
          reviewerName: null,
          reviewedAt: null,
          reviewUrl: null,
        },
      ]),
    ).rejects.toBeInstanceOf(AnalysisTargetAccessError);
    await expect(
      ingestReviewsForOwnedTarget(
        connection.db,
        reviewSource,
        ownerB,
        target.id,
      ),
    ).rejects.toBeInstanceOf(AnalysisTargetAccessError);
    expect(reviewSource.fetchReviews).not.toHaveBeenCalled();
  });

  it('records a failed attempt without creating fabricated reviews', async () => {
    const owner = { userId: 'user_owner_a' };
    const target = await createAnalysisTarget(connection.db, owner, {
      entityName: 'Unavailable Restaurant',
      platform: 'google',
      sourceUrl: 'https://www.google.com/maps/place/Unavailable+Restaurant',
    });
    const reviewSource = {
      fetchReviews: vi
        .fn()
        .mockRejectedValue(
          new ReviewSourceError('The review source is unavailable.'),
        ),
    };

    await expect(
      ingestReviewsForOwnedTarget(
        connection.db,
        reviewSource,
        owner,
        target.id,
      ),
    ).rejects.toMatchObject({
      name: 'IngestionError',
      message: 'The review source is unavailable.',
    });

    const [attempt, persistedReviews] = await Promise.all([
      getLatestIngestionAttemptForOwnedTarget(connection.db, owner, target.id),
      listReviewsForOwnedTarget(connection.db, owner, target.id),
    ]);
    expect(attempt).toMatchObject({
      status: 'failed',
      receivedCount: 0,
      savedCount: 0,
      rejectedCount: 0,
      errorMessage: 'The review source is unavailable.',
    });
    expect(persistedReviews).toEqual([]);
  });

  it('fails when every returned review lacks required data', async () => {
    const owner = { userId: 'user_owner_a' };
    const target = await createAnalysisTarget(connection.db, owner, {
      entityName: 'Incomplete Reviews Restaurant',
      platform: 'google',
      sourceUrl:
        'https://www.google.com/maps/place/Incomplete+Reviews+Restaurant',
    });

    await expect(
      ingestReviewsForOwnedTarget(
        connection.db,
        {
          fetchReviews: vi
            .fn()
            .mockResolvedValue([{ reviewText: '', rating: 5 }]),
        },
        owner,
        target.id,
      ),
    ).rejects.toBeInstanceOf(IngestionError);

    const persistedReviews = await listReviewsForOwnedTarget(
      connection.db,
      owner,
      target.id,
    );
    expect(persistedReviews).toEqual([]);
  });
  it('S3-011: reconciles historical reviews and preserves distinct provider IDs', async () => {
    const owner = { userId: 'historical_review_owner' };

    const target = await createAnalysisTarget(connection.db, owner, {
      entityName: 'Historical Cafe',
      platform: 'google',
      sourceUrl: 'https://www.google.com/maps/place/Historical+Cafe',
    });

    // Simulate a review saved before source IDs were generated.
    await persistReviewsForOwnedTarget(connection.db, owner, target.id, [
      {
        sourceReviewId: null,
        reviewText: 'Great pastries.',
        rating: 5,
        reviewerName: 'Kim',
        reviewedAt: null,
        reviewUrl: null,
      },
    ]);

    const source = {
      fetchReviews: vi
        .fn()
        .mockResolvedValueOnce([
          {
            sourceReviewId: 'fingerprint:older',
            reviewText: 'Great pastries.',
            rating: 5,
            reviewerName: 'Kim',
          },
        ])
        .mockResolvedValueOnce([
          {
            sourceReviewId: 'fingerprint:newer',
            reviewText: 'Great pastries.',
            rating: 5,
            reviewerName: 'Kim',
          },
        ])
        .mockResolvedValueOnce([
          {
            sourceReviewId: 'real-provider-id',
            reviewText: 'Great pastries.',
            rating: 5,
            reviewerName: 'Kim',
          },
        ]),
    };

    const first = await ingestReviewsForOwnedTarget(
      connection.db,
      source,
      owner,
      target.id,
    );

    const second = await ingestReviewsForOwnedTarget(
      connection.db,
      source,
      owner,
      target.id,
    );

    let saved = await listReviewsForOwnedTarget(
      connection.db,
      owner,
      target.id,
    );

    expect(first.attempt.savedCount).toBe(0);
    expect(second.attempt.savedCount).toBe(0);
    expect(saved).toHaveLength(1);
    expect(saved[0]?.sourceReviewId).toBe('fingerprint:newer');

    // A distinct genuine provider ID must not be merged by fingerprint.
    const third = await ingestReviewsForOwnedTarget(
      connection.db,
      source,
      owner,
      target.id,
    );

    saved = await listReviewsForOwnedTarget(connection.db, owner, target.id);

    expect(third.attempt.savedCount).toBe(1);
    expect(saved).toHaveLength(2);
  });
});
