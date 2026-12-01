import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

vi.mock('@clerk/fastify', () => ({
  clerkPlugin: async () => {},
  getAuth: (request: { headers: Record<string, unknown> }) => {
    const userId = request.headers['x-test-user'];
    return typeof userId === 'string'
      ? { isAuthenticated: true, userId }
      : { isAuthenticated: false, userId: null };
  },
}));

import { buildApp } from '../app.js';
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from '../db/client.js';
import { analysisTargets, ingestionAttempts, reviews } from '../db/schema.js';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl) {
  throw new Error('TEST_DATABASE_URL is required to run review API tests.');
}
if (testDatabaseUrl === process.env.DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must use a separate test database.');
}

describe('S3-015 complete persisted review dataset API', () => {
  let connection: DatabaseConnection;
  let app: ReturnType<typeof buildApp>;
  let targetId: string;
  const targetIds: string[] = [];
  const owner = 's3-015-owner';
  const headers = { 'x-test-user': owner };
  const fetchReviews = vi.fn(async () => {
    throw new Error('Browsing must not fetch provider reviews.');
  });

  async function createTarget(ownerId = owner) {
    const [target] = await connection.db
      .insert(analysisTargets)
      .values({
        ownerId,
        entityName: 'Dataset test cafe',
        platform: 'google',
        sourceUrl: 'https://www.google.com/maps/place/Dataset+test+cafe',
      })
      .returning();
    targetIds.push(target.id);
    return target.id;
  }

  function browse(id = targetId) {
    return app.inject({ url: `/api/analysis-targets/${id}/reviews`, headers });
  }

  beforeAll(async () => {
    connection = createDatabaseConnection(testDatabaseUrl);
    await migrate(connection.db, {
      migrationsFolder: resolve(process.cwd(), 'drizzle'),
    });
  });

  beforeEach(async () => {
    fetchReviews.mockClear();
    targetId = await createTarget();
    app = buildApp({
      logger: false,
      api: { database: connection.db, reviewSource: { fetchReviews } },
    });
    await app.ready();
  });

  afterEach(async () => {
    await app?.close();
    if (targetIds.length) {
      await connection.db
        .delete(analysisTargets)
        .where(inArray(analysisTargets.id, targetIds));
      targetIds.length = 0;
    }
    expect(fetchReviews).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await connection?.close();
  });

  it('returns every persisted review beyond the preview limit with exact metadata', async () => {
    const text = 'Complete review text.\n'.repeat(200);
    const stored = await connection.db
      .insert(reviews)
      .values(
        Array.from({ length: 12 }, (_, index) => ({
          analysisTargetId: targetId,
          text: `${index}: ${text}`,
          rating: (index % 5) + 1,
          sourceReviewId: `source-${index}`,
          reviewerName: index === 0 ? 'Test reviewer' : null,
          reviewDate: index === 0 ? '2026-01-01' : null,
          reviewUrl: index === 0 ? 'https://example.com/review' : null,
          sourceMetadata: index === 0 ? { language: 'en' } : null,
          createdAt: new Date(Date.UTC(2026, 0, index + 1)),
        })),
      )
      .returning();

    const response = await browse();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      reviewCount: 12,
      reviews: stored.map((review) => ({
        id: review.id,
        analysisTargetId: targetId,
        sourceReviewId: review.sourceReviewId,
        reviewText: review.text,
        rating: review.rating,
        reviewerName: review.reviewerName,
        reviewedAt: review.reviewDate,
        reviewUrl: review.reviewUrl,
        sourceMetadata: review.sourceMetadata,
        createdAt: review.createdAt.toISOString(),
      })),
    });
  });

  it('orders by persistence date and then ID, independently of source date and insertion order', async () => {
    const ids = [1, 2, 3].map(
      (number) => `00000000-0000-4000-8000-00000000000${number}`,
    );
    await connection.db.insert(reviews).values([
      {
        id: ids[1],
        analysisTargetId: targetId,
        text: 'Third',
        rating: 3,
        createdAt: new Date('2026-02-01'),
        reviewDate: '2020-01-01',
      },
      {
        id: ids[0],
        analysisTargetId: targetId,
        text: 'Second',
        rating: 2,
        createdAt: new Date('2026-02-01'),
        reviewDate: null,
      },
      {
        id: ids[2],
        analysisTargetId: targetId,
        text: 'First',
        rating: 1,
        createdAt: new Date('2026-01-01'),
        reviewDate: '2026-12-01',
      },
    ]);
    const first = await browse();
    expect(first.statusCode).toBe(200);
    expect(
      first.json().reviews.map((review: { id: string }) => review.id),
    ).toEqual([ids[2], ids[0], ids[1]]);
    expect((await browse()).json()).toEqual(first.json());
  });

  it('returns an empty dataset for an owned target with no reviews', async () => {
    const response = await browse();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ reviews: [], reviewCount: 0 });
  });

  it('isolates the selected target from other targets owned by either user', async () => {
    const sameOwnerTarget = await createTarget();
    const otherOwnerTarget = await createTarget('s3-015-other-owner');
    const [selected] = await connection.db
      .insert(reviews)
      .values([
        { analysisTargetId: targetId, text: 'Selected dataset', rating: 5 },
        {
          analysisTargetId: sameOwnerTarget,
          text: 'Another analysis',
          rating: 4,
        },
        { analysisTargetId: otherOwnerTarget, text: 'Another user', rating: 3 },
      ])
      .returning();
    const response = await browse();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      reviewCount: 1,
      reviews: [{ id: selected.id, analysisTargetId: targetId }],
    });
    expect(response.json().reviews).toHaveLength(1);

    const denied = await app.inject({
      url: `/api/analysis-targets/${otherOwnerTarget}/reviews?ownerId=s3-015-other-owner`,
      headers,
    });
    const missing = await browse(randomUUID());
    expect(denied.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    expect(denied.json()).toEqual({ error: 'Analysis target was not found.' });
    expect(missing.json()).toEqual(denied.json());
  });

  it('requires authentication and rejects malformed target IDs before querying the database', async () => {
    const select = vi.spyOn(connection.db, 'select');
    const unauthorized = await app.inject({
      url: `/api/analysis-targets/${targetId}/reviews?ownerId=${owner}`,
    });
    expect(unauthorized.statusCode).toBe(401);
    expect(unauthorized.json()).toEqual({ error: 'Authentication required.' });
    const malformed = await browse('not-a-uuid');
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json()).toEqual({
      error: 'Analysis target ID is invalid.',
    });
    expect(select).not.toHaveBeenCalled();
  });

  it('reads the current dataset after persisted changes, regardless of the latest ingestion status or counts', async () => {
    const [original] = await connection.db
      .insert(reviews)
      .values({
        analysisTargetId: targetId,
        text: 'Original review',
        rating: 2,
      })
      .returning();
    expect((await browse()).json().reviewCount).toBe(1);

    await connection.db.transaction(async (tx) => {
      await tx
        .update(reviews)
        .set({ text: 'Updated review', rating: 5 })
        .where(eq(reviews.id, original.id));
      await tx.insert(reviews).values({
        analysisTargetId: targetId,
        text: 'Newly persisted review',
        rating: 4,
      });
      await tx.insert(ingestionAttempts).values({
        analysisTargetId: targetId,
        status: 'failed',
        savedCount: 0,
        errorMessage: 'Provider unavailable.',
      });
    });
    const response = await browse();
    expect(response.statusCode).toBe(200);
    expect(response.json().reviewCount).toBe(2);
    expect(response.json().reviews).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: original.id,
          reviewText: 'Updated review',
          rating: 5,
        }),
        expect.objectContaining({
          reviewText: 'Newly persisted review',
          rating: 4,
        }),
      ]),
    );
  });

  it('returns a safe error when database access fails', async () => {
    vi.spyOn(connection.db, 'select').mockImplementationOnce(() => {
      throw new Error('Internal database connection details');
    });
    const response = await browse();
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: 'An unexpected error occurred.' });
  });
});
