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
import {
  analysisTargets,
  ingestionAttempts,
  qaHistory,
  reviews,
} from '../db/schema.js';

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

  function browse(id = targetId, query = '') {
    return app.inject({
      url: `/api/analysis-targets/${id}/reviews${query ? `?${query}` : ''}`,
      headers,
    });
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
    const filtered = await browse(targetId, 'minRating=2');
    expect(
      filtered.json().reviews.map((review: { id: string }) => review.id),
    ).toEqual([ids[0], ids[1]]);
    expect((await browse(targetId, 'minRating=2')).json()).toEqual(
      filtered.json(),
    );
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
        {
          analysisTargetId: targetId,
          text: 'Selected dataset',
          rating: 5,
          reviewDate: '2026-01-15',
        },
        {
          analysisTargetId: sameOwnerTarget,
          text: 'Another analysis',
          rating: 4,
          reviewDate: '2026-01-15',
        },
        {
          analysisTargetId: otherOwnerTarget,
          text: 'Another user',
          rating: 3,
          reviewDate: '2026-01-15',
        },
      ])
      .returning();
    for (const query of [
      '',
      'minRating=3&maxRating=5&startDate=2026-01-01&endDate=2026-01-31',
    ]) {
      const response = await browse(targetId, query);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        reviewCount: 1,
        reviews: [{ id: selected.id, analysisTargetId: targetId }],
      });
      expect(response.json().reviews).toHaveLength(1);
    }

    const denied = await app.inject({
      url: `/api/analysis-targets/${otherOwnerTarget}/reviews?ownerId=s3-015-other-owner&minRating=3&startDate=2026-01-01`,
      headers,
    });
    const missing = await browse(
      randomUUID(),
      'minRating=3&startDate=2026-01-01',
    );
    expect(denied.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    expect(denied.json()).toEqual({ error: 'Analysis target was not found.' });
    expect(missing.json()).toEqual(denied.json());
  });

  it('requires authentication and rejects malformed target IDs before querying the database', async () => {
    const select = vi.spyOn(connection.db, 'select');
    const unauthorized = await app.inject({
      url: `/api/analysis-targets/${targetId}/reviews?ownerId=${owner}&minRating=invalid`,
    });
    expect(unauthorized.statusCode).toBe(401);
    expect(unauthorized.json()).toEqual({ error: 'Authentication required.' });
    const malformed = await browse('not-a-uuid', 'minRating=4');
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
    expect((await browse(targetId, 'minRating=4')).json()).toEqual({
      reviews: [],
      reviewCount: 0,
    });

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
    expect((await browse(targetId, 'minRating=4')).json()).toEqual(
      response.json(),
    );
  });

  describe('S3-016 filters on the current persisted dataset', () => {
    const fixtures = [
      { text: 'Before', rating: 1, reviewDate: '2026-01-09T23:59:59.999Z' },
      { text: 'Start', rating: 2, reviewDate: '2026-01-10' },
      { text: 'Middle', rating: 3, reviewDate: '2026-01-15T12:00:00Z' },
      { text: 'Fractional', rating: 3.5, reviewDate: '2026-01-15' },
      { text: 'End', rating: 4, reviewDate: '2026-01-20T23:59:59.999999Z' },
      { text: 'Offset', rating: 5, reviewDate: '2026-01-21T00:30:00+01:00' },
      { text: 'After', rating: 5, reviewDate: '2026-01-21T00:00:00Z' },
      { text: 'Missing', rating: 4, reviewDate: null },
      { text: 'Relative', rating: 4, reviewDate: '2 weeks ago' },
      { text: 'Nonstandard', rating: 4, reviewDate: '01/15/2026' },
      { text: 'Invalid', rating: 4, reviewDate: '2026-02-30' },
      { text: 'No timezone', rating: 4, reviewDate: '2026-01-15T12:00:00' },
    ];
    const undated = [
      'Missing',
      'Relative',
      'Nonstandard',
      'Invalid',
      'No timezone',
    ];

    beforeEach(async () => {
      await connection.db.insert(reviews).values(
        fixtures.map((review, index) => ({
          ...review,
          analysisTargetId: targetId,
          createdAt: new Date(Date.UTC(2026, 0, 10, 0, 0, index)),
        })),
      );
    });

    it.each([
      ['minRating=4', ['End', 'Offset', 'After', ...undated]],
      [
        'minRating=3',
        ['Middle', 'Fractional', 'End', 'Offset', 'After', ...undated],
      ],
      ['maxRating=2', ['Before', 'Start']],
      [
        'minRating=2&maxRating=4',
        ['Start', 'Middle', 'Fractional', 'End', ...undated],
      ],
      ['minRating=3.5&maxRating=3.5', ['Fractional']],
      [
        'startDate=2026-01-10&endDate=2026-01-20',
        ['Start', 'Middle', 'Fractional', 'End', 'Offset'],
      ],
      ['startDate=2026-01-20', ['End', 'Offset', 'After']],
      ['endDate=2026-01-10', ['Before', 'Start']],
      ['startDate=2026-01-20&endDate=2026-01-20', ['End', 'Offset']],
      [
        'minRating=3&maxRating=4&startDate=2026-01-10&endDate=2026-01-20',
        ['Middle', 'Fractional', 'End'],
      ],
      ['minRating=5&endDate=2026-01-10', []],
    ])('applies %s with inclusive AND semantics', async (query, expected) => {
      const response = await browse(targetId, query);
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.reviewCount).toBe(expected.length);
      expect(
        body.reviews.map((review: { reviewText: string }) => review.reviewText),
      ).toEqual(expected);
      // Filtering preserves the exact persisted source metadata in the API.
      expect(
        body.reviews.map(
          (review: { reviewedAt: string | null }) => review.reviewedAt,
        ),
      ).toEqual(
        fixtures
          .filter((review) => expected.includes(review.text))
          .map((review) => review.reviewDate),
      );
    });

    it('clears filters without mutating reviews, targets, ingestion attempts, or Q&A history', async () => {
      await connection.db.insert(ingestionAttempts).values({
        analysisTargetId: targetId,
        status: 'succeeded',
        receivedCount: 99,
        savedCount: 99,
      });
      await connection.db.insert(qaHistory).values({
        analysisTargetId: targetId,
        question: 'How is the service?',
        response: {
          status: 'answered',
          answer: 'Customers describe friendly service.',
          reviewsUsed: 2,
          totalReviews: fixtures.length,
        },
      });
      const snapshot = () =>
        Promise.all([
          connection.db
            .select()
            .from(analysisTargets)
            .where(eq(analysisTargets.id, targetId)),
          connection.db
            .select()
            .from(reviews)
            .where(eq(reviews.analysisTargetId, targetId))
            .orderBy(reviews.id),
          connection.db
            .select()
            .from(ingestionAttempts)
            .where(eq(ingestionAttempts.analysisTargetId, targetId))
            .orderBy(ingestionAttempts.id),
          connection.db
            .select()
            .from(qaHistory)
            .where(eq(qaHistory.analysisTargetId, targetId))
            .orderBy(qaHistory.id),
        ]);
      const before = await snapshot();
      const original = await browse();
      expect(original.json().reviewCount).toBe(fixtures.length);
      expect(
        (await browse(targetId, 'minRating=4&startDate=2026-01-20')).json()
          .reviewCount,
      ).toBe(3);
      expect(
        (await browse(targetId, 'maxRating=1&startDate=2026-01-20')).json(),
      ).toEqual({ reviews: [], reviewCount: 0 });
      expect((await browse(targetId, 'minRating=bad')).statusCode).toBe(400);
      const cleared = await browse();
      expect(cleared.statusCode).toBe(200);
      expect(cleared.json()).toEqual(original.json());
      expect(await snapshot()).toEqual(before);
    });
  });

  it.each([
    'minRating=',
    'minRating=0',
    'maxRating=6',
    'minRating=-1',
    'maxRating=NaN',
    'minRating=Infinity',
    'minRating=4stars',
    'minRating=0x4',
    'maxRating=4e0',
    'maxRating=%20',
    'minRating=2&minRating=4',
    'maxRating=2&maxRating=4',
    'minRating=5&maxRating=1',
    'startDate=',
    'endDate=null',
    'startDate=2026-02-29',
    'endDate=2026-04-31',
    'startDate=2026-13-01',
    'endDate=0000-01-01',
    'startDate=2026-1-01',
    'startDate=01/01/2026',
    'endDate=2026-01-01T00:00:00Z',
    'startDate=2026-01-02&endDate=2026-01-01',
    'startDate=2026-01-01&startDate=2026-01-02',
    'endDate=2026-01-01&endDate=2026-01-02',
  ])('rejects invalid filters before database access: %s', async (query) => {
    const select = vi.spyOn(connection.db, 'select');
    const response = await browse(targetId, query);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: expect.any(String) });
    expect(select).not.toHaveBeenCalled();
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
