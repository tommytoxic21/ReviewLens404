import 'dotenv/config';
import { resolve } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import Fastify, { type FastifyInstance } from 'fastify';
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

const getAuth = vi.hoisted(() =>
  vi.fn((request: { headers: Record<string, unknown> }) => {
    const userId = request.headers['x-test-user'];
    return typeof userId === 'string'
      ? { isAuthenticated: true, userId }
      : { isAuthenticated: false, userId: null };
  }),
);

vi.mock('@clerk/fastify', () => ({ getAuth }));

import {
  createDatabaseConnection,
  type DatabaseConnection,
} from '../db/client.js';
import {
  analysisTargets,
  ingestionAttempts,
  reviews,
  savedAnalyses,
} from '../db/schema.js';
import { registerApiRoutes } from '../api/routes.js';
import type { ReviewQaModel } from '../qa/openAiReviewQa.js';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

if (!testDatabaseUrl) {
  throw new Error('TEST_DATABASE_URL is required to run API tests.');
}

if (testDatabaseUrl === process.env.DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must use a separate test database.');
}

describe('saved analysis API', () => {
  let connection: DatabaseConnection;
  let app: FastifyInstance;
  const qaModel: ReviewQaModel = {
    answer: vi.fn(async (_question, context) => ({
      status: 'answered',
      supportingReviewIds: context.reviews.map((review) => review.id),
      answer: `${context.targetName}: ${context.reviews.length} reviews`,
    })),
  };
  const fetchReviews = vi.fn().mockResolvedValue([]);

  beforeAll(async () => {
    connection = createDatabaseConnection(testDatabaseUrl);
    await migrate(connection.db, {
      migrationsFolder: resolve(process.cwd(), 'drizzle'),
    });
  });

  beforeEach(async () => {
    await connection.db.delete(analysisTargets);
    fetchReviews.mockClear();
    app = Fastify();
    app.decorateRequest('authenticationContext', null);
    await app.register(
      async (api) =>
        registerApiRoutes(api, {
          database: connection.db,
          reviewSource: { fetchReviews },
          qaModel,
        }),
      { prefix: '/api' },
    );
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  afterAll(async () => {
    await connection.db.delete(analysisTargets);
    await connection.close();
  });

  async function createTarget(userId: string): Promise<string> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/analysis-targets',
      headers: { 'x-test-user': userId },
      payload: {
        entityName: 'Suggested Cafe',
        platform: 'google',
        sourceUrl: 'https://www.google.com/maps/place/Suggested+Cafe',
      },
    });
    expect(response.statusCode).toBe(201);
    return response.json<{ target: { id: string } }>().target.id;
  }

  it('saves the name, authenticated owner, source, and target association', async () => {
    const targetId = await createTarget('analysis_owner');
    const response = await app.inject({
      method: 'POST',
      url: '/api/analyses',
      headers: { 'x-test-user': 'analysis_owner' },
      payload: {
        name: 'Downtown lunch review',
        analysisTargetId: targetId,
        ownerId: 'untrusted_request_owner',
        sourceUrl: 'https://example.invalid/should-not-replace-source',
      },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      analysis: {
        name: 'Downtown lunch review',
        ownerId: 'analysis_owner',
        sourceUrl: 'https://www.google.com/maps/place/Suggested+Cafe',
        analysisTargetId: targetId,
      },
    });

    const ownerList = await app.inject({
      method: 'GET',
      url: '/api/analyses',
      headers: { 'x-test-user': 'analysis_owner' },
    });
    expect(ownerList.json()).toMatchObject({
      analyses: [
        {
          name: 'Downtown lunch review',
          analysisTargetId: targetId,
        },
      ],
    });
  });

  it('defaults the name from the target and rejects whitespace-only names', async () => {
    const targetId = await createTarget('default_owner');
    const defaultResponse = await app.inject({
      method: 'POST',
      url: '/api/analyses',
      headers: { 'x-test-user': 'default_owner' },
      payload: { analysisTargetId: targetId },
    });

    expect(defaultResponse.statusCode).toBe(201);
    expect(defaultResponse.json()).toMatchObject({
      analysis: { name: 'Suggested Cafe' },
    });

    const blankResponse = await app.inject({
      method: 'POST',
      url: '/api/analyses',
      headers: { 'x-test-user': 'default_owner' },
      payload: { name: '   ', analysisTargetId: targetId },
    });
    expect(blankResponse.statusCode).toBe(400);

    const longNameResponse = await app.inject({
      method: 'POST',
      url: '/api/analyses',
      headers: { 'x-test-user': 'default_owner' },
      payload: { name: 'a'.repeat(201), analysisTargetId: targetId },
    });
    expect(longNameResponse.statusCode).toBe(400);
  });

  it('rejects unauthenticated requests and isolates saved analyses by owner', async () => {
    const targetId = await createTarget('owner_a');
    const savedResponse = await app.inject({
      method: 'POST',
      url: '/api/analyses',
      headers: { 'x-test-user': 'owner_a' },
      payload: { name: 'Private analysis', analysisTargetId: targetId },
    });
    const analysisId = savedResponse.json<{ analysis: { id: string } }>()
      .analysis.id;

    const unauthenticated = await app.inject({
      method: 'GET',
      url: '/api/analyses',
    });
    expect(unauthenticated.statusCode).toBe(401);

    const otherOwnerList = await app.inject({
      method: 'GET',
      url: '/api/analyses',
      headers: { 'x-test-user': 'owner_b' },
    });
    expect(otherOwnerList.json()).toEqual({ analyses: [] });

    const otherOwnerGet = await app.inject({
      method: 'GET',
      url: `/api/analyses/${analysisId}`,
      headers: { 'x-test-user': 'owner_b' },
    });
    expect(otherOwnerGet.statusCode).toBe(404);
  });

  it('lists saved analyses newest first', async () => {
    const targetId = await createTarget('list_order_owner');
    await connection.db.insert(savedAnalyses).values([
      {
        ownerId: 'list_order_owner',
        name: 'Older analysis',
        sourceUrl: 'https://www.google.com/maps/place/Suggested+Cafe',
        analysisTargetId: targetId,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      },
      {
        ownerId: 'list_order_owner',
        name: 'Newer analysis',
        sourceUrl: 'https://www.google.com/maps/place/Suggested+Cafe',
        analysisTargetId: targetId,
        createdAt: new Date('2026-01-02T00:00:00.000Z'),
      },
    ]);

    const response = await app.inject({
      method: 'GET',
      url: '/api/analyses',
      headers: { 'x-test-user': 'list_order_owner' },
    });

    expect(response.statusCode).toBe(200);
    expect(
      response
        .json<{ analyses: { name: string }[] }>()
        .analyses.map((analysis) => analysis.name),
    ).toEqual(['Newer analysis', 'Older analysis']);
  });

  it('reopens a saved analysis with its persisted preview and summary in a fresh app session', async () => {
    const targetId = await createTarget('reopen_owner');
    const savedResponse = await app.inject({
      method: 'POST',
      url: '/api/analyses',
      headers: { 'x-test-user': 'reopen_owner' },
      payload: { name: 'Named saved analysis', analysisTargetId: targetId },
    });
    const analysisId = savedResponse.json<{ analysis: { id: string } }>()
      .analysis.id;
    await connection.db.insert(reviews).values(
      Array.from({ length: 10 }, (_, index) => ({
        analysisTargetId: targetId,
        text: `Persisted review ${index + 1}`,
        rating: (index % 5) + 1,
        sourceReviewId: `reopen-review-${index + 1}`,
        createdAt: new Date(Date.UTC(2026, 0, index + 1)),
      })),
    );
    await connection.db.insert(ingestionAttempts).values({
      analysisTargetId: targetId,
      status: 'succeeded',
      receivedCount: 12,
      savedCount: 10,
      rejectedCount: 2,
      errorMessage: null,
    });
    const reviewsBefore = await connection.db
      .select()
      .from(reviews)
      .where(eq(reviews.analysisTargetId, targetId));
    const attemptsBefore = await connection.db
      .select()
      .from(ingestionAttempts)
      .where(eq(ingestionAttempts.analysisTargetId, targetId));

    const unauthorized = await app.inject({
      method: 'GET',
      url: `/api/analyses/${analysisId}/workspace`,
      headers: { 'x-test-user': 'reopen_other_owner' },
    });
    expect(unauthorized.statusCode).toBe(404);

    const unauthenticated = await app.inject({
      method: 'GET',
      url: `/api/analyses/${analysisId}/workspace`,
    });
    expect(unauthenticated.statusCode).toBe(401);

    const nonexistent = await app.inject({
      method: 'GET',
      url: '/api/analyses/98f8879e-e3ce-4996-a30a-54b3bc4c8b3f/workspace',
      headers: { 'x-test-user': 'reopen_owner' },
    });
    expect(nonexistent.statusCode).toBe(404);

    await app.close();
    app = Fastify();
    app.decorateRequest('authenticationContext', null);
    await app.register(
      async (api) =>
        registerApiRoutes(api, {
          database: connection.db,
          reviewSource: { fetchReviews },
          qaModel,
        }),
      { prefix: '/api' },
    );
    await app.ready();

    const response = await app.inject({
      method: 'GET',
      url: `/api/analyses/${analysisId}/workspace`,
      headers: { 'x-test-user': 'reopen_owner' },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      analysis: {
        id: analysisId,
        name: 'Named saved analysis',
        analysisTargetId: targetId,
      },
      target: {
        id: targetId,
        entityName: 'Suggested Cafe',
        sourceUrl: 'https://www.google.com/maps/place/Suggested+Cafe',
      },
      reviewCount: 10,
      averageRating: 3,
      reviews: [
        { sourceReviewId: 'reopen-review-10' },
        { sourceReviewId: 'reopen-review-9' },
        { sourceReviewId: 'reopen-review-8' },
        { sourceReviewId: 'reopen-review-7' },
        { sourceReviewId: 'reopen-review-6' },
        { sourceReviewId: 'reopen-review-5' },
        { sourceReviewId: 'reopen-review-4' },
        { sourceReviewId: 'reopen-review-3' },
      ],
      latestIngestion: {
        status: 'succeeded',
        receivedCount: 12,
        savedCount: 10,
        rejectedCount: 2,
      },
    });
    expect(response.json<{ reviews: unknown[] }>().reviews).toHaveLength(8);
    expect(fetchReviews).not.toHaveBeenCalled();
    expect(
      await connection.db
        .select()
        .from(reviews)
        .where(eq(reviews.analysisTargetId, targetId)),
    ).toEqual(reviewsBefore);
    expect(
      await connection.db
        .select()
        .from(ingestionAttempts)
        .where(eq(ingestionAttempts.analysisTargetId, targetId)),
    ).toEqual(attemptsBefore);
  });

  it('renames only the display name and preserves the source, reviews, and Q&A context', async () => {
    const targetId = await createTarget('rename_owner');
    const savedResponse = await app.inject({
      method: 'POST',
      url: '/api/analyses',
      headers: { 'x-test-user': 'rename_owner' },
      payload: { name: 'Original display name', analysisTargetId: targetId },
    });
    const analysisId = savedResponse.json<{ analysis: { id: string } }>()
      .analysis.id;
    await connection.db.insert(reviews).values({
      analysisTargetId: targetId,
      text: 'The service was excellent.',
      rating: 5,
      sourceReviewId: 'rename-review-1',
    });

    const targetBefore = await app.inject({
      method: 'GET',
      url: `/api/analysis-targets/${targetId}`,
      headers: { 'x-test-user': 'rename_owner' },
    });
    const questionBefore = await app.inject({
      method: 'POST',
      url: `/api/analysis-targets/${targetId}/questions`,
      headers: { 'x-test-user': 'rename_owner' },
      payload: { question: 'What did the reviewer say?' },
    });

    const response = await app.inject({
      method: 'PATCH',
      url: `/api/analyses/${analysisId}`,
      headers: { 'x-test-user': 'rename_owner' },
      payload: { name: '  Updated display name  ' },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      analysis: {
        id: analysisId,
        name: 'Updated display name',
        sourceUrl: 'https://www.google.com/maps/place/Suggested+Cafe',
        analysisTargetId: targetId,
      },
    });

    const targetAfter = await app.inject({
      method: 'GET',
      url: `/api/analysis-targets/${targetId}`,
      headers: { 'x-test-user': 'rename_owner' },
    });
    const questionAfter = await app.inject({
      method: 'POST',
      url: `/api/analysis-targets/${targetId}/questions`,
      headers: { 'x-test-user': 'rename_owner' },
      payload: { question: 'What did the reviewer say?' },
    });

    expect(targetAfter.json()).toEqual(targetBefore.json());
    expect(questionAfter.json()).toEqual(questionBefore.json());
    expect(qaModel.answer).toHaveBeenCalledTimes(2);
  });

  it('validates names and prevents unauthorized, unauthenticated, and missing renames', async () => {
    const targetId = await createTarget('rename_owner');
    const savedResponse = await app.inject({
      method: 'POST',
      url: '/api/analyses',
      headers: { 'x-test-user': 'rename_owner' },
      payload: { name: 'Unchanged name', analysisTargetId: targetId },
    });
    const analysisId = savedResponse.json<{ analysis: { id: string } }>()
      .analysis.id;

    for (const name of ['', '   ', 'a'.repeat(201)]) {
      const invalid = await app.inject({
        method: 'PATCH',
        url: `/api/analyses/${analysisId}`,
        headers: { 'x-test-user': 'rename_owner' },
        payload: { name },
      });
      expect(invalid.statusCode).toBe(400);
    }

    const extraFields = await app.inject({
      method: 'PATCH',
      url: `/api/analyses/${analysisId}`,
      headers: { 'x-test-user': 'rename_owner' },
      payload: { name: 'Changed name', sourceUrl: 'https://example.invalid' },
    });
    expect(extraFields.statusCode).toBe(400);

    const otherOwner = await app.inject({
      method: 'PATCH',
      url: `/api/analyses/${analysisId}`,
      headers: { 'x-test-user': 'another_owner' },
      payload: { name: 'Unauthorized name' },
    });
    expect(otherOwner.statusCode).toBe(404);

    const unauthenticated = await app.inject({
      method: 'PATCH',
      url: `/api/analyses/${analysisId}`,
      payload: { name: 'Unauthenticated name' },
    });
    expect(unauthenticated.statusCode).toBe(401);

    const nonexistent = await app.inject({
      method: 'PATCH',
      url: '/api/analyses/98f8879e-e3ce-4996-a30a-54b3bc4c8b3f',
      headers: { 'x-test-user': 'rename_owner' },
      payload: { name: 'Missing analysis' },
    });
    expect(nonexistent.statusCode).toBe(404);

    const unchanged = await app.inject({
      method: 'GET',
      url: `/api/analyses/${analysisId}`,
      headers: { 'x-test-user': 'rename_owner' },
    });
    expect(unchanged.json()).toMatchObject({
      analysis: { name: 'Unchanged name' },
    });
  });

  it('copies a saved analysis into an independent target with its persisted state', async () => {
    const targetId = await createTarget('save_as_owner');
    const savedResponse = await app.inject({
      method: 'POST',
      url: '/api/analyses',
      headers: { 'x-test-user': 'save_as_owner' },
      payload: { name: 'Original cafe analysis', analysisTargetId: targetId },
    });
    const sourceAnalysisId = savedResponse.json<{ analysis: { id: string } }>()
      .analysis.id;
    await connection.db.insert(reviews).values({
      analysisTargetId: targetId,
      text: 'Original persisted review.',
      rating: 4,
      sourceReviewId: 'stable-source-review-id',
      reviewerName: 'Review Author',
      reviewDate: '2026-10-12T00:00:00.000Z',
      reviewUrl: 'https://example.test/review/1',
      sourceMetadata: { verified: true },
    });
    await connection.db.insert(ingestionAttempts).values({
      analysisTargetId: targetId,
      status: 'succeeded',
      receivedCount: 2,
      savedCount: 1,
      rejectedCount: 1,
      startedAt: new Date('2026-10-12T00:00:00.000Z'),
      completedAt: new Date('2026-10-12T00:01:00.000Z'),
    });

    const unauthorized = await app.inject({
      method: 'POST',
      url: `/api/analyses/${sourceAnalysisId}/save-as`,
      headers: { 'x-test-user': 'other_owner' },
      payload: { name: 'Unauthorized copy' },
    });
    expect(unauthorized.statusCode).toBe(404);

    for (const name of ['', '   ', 'a'.repeat(201)]) {
      const invalid = await app.inject({
        method: 'POST',
        url: `/api/analyses/${sourceAnalysisId}/save-as`,
        headers: { 'x-test-user': 'save_as_owner' },
        payload: { name },
      });
      expect(invalid.statusCode).toBe(400);
    }

    const response = await app.inject({
      method: 'POST',
      url: `/api/analyses/${sourceAnalysisId}/save-as`,
      headers: { 'x-test-user': 'save_as_owner' },
      payload: { name: 'Copied cafe analysis', ownerId: 'spoofed_owner' },
    });
    expect(response.statusCode).toBe(400);

    const copyResponse = await app.inject({
      method: 'POST',
      url: `/api/analyses/${sourceAnalysisId}/save-as`,
      headers: { 'x-test-user': 'save_as_owner' },
      payload: { name: '  Copied cafe analysis  ' },
    });
    expect(copyResponse.statusCode, copyResponse.body).toBe(201);
    const copy = copyResponse.json<{
      analysis: {
        id: string;
        ownerId: string;
        name: string;
        sourceUrl: string;
        analysisTargetId: string;
      };
    }>().analysis;
    expect(copy).toMatchObject({
      ownerId: 'save_as_owner',
      name: 'Copied cafe analysis',
      sourceUrl: 'https://www.google.com/maps/place/Suggested+Cafe',
    });
    expect(copy.id).not.toBe(sourceAnalysisId);
    expect(copy.analysisTargetId).not.toBe(targetId);

    const [sourceReview] = await connection.db
      .select()
      .from(reviews)
      .where(eq(reviews.analysisTargetId, targetId));
    const [copiedReview] = await connection.db
      .select()
      .from(reviews)
      .where(eq(reviews.analysisTargetId, copy.analysisTargetId));
    if (!sourceReview || !copiedReview) {
      throw new Error('Expected the source and copied review records.');
    }
    expect(copiedReview).toMatchObject({
      ...sourceReview,
      id: expect.any(String),
      analysisTargetId: copy.analysisTargetId,
    });
    expect(copiedReview.sourceReviewId).toBe(sourceReview.sourceReviewId);
    expect(copiedReview.id).not.toBe(sourceReview.id);

    const originalWorkspace = await app.inject({
      method: 'GET',
      url: `/api/analysis-targets/${targetId}`,
      headers: { 'x-test-user': 'save_as_owner' },
    });
    const copiedWorkspace = await app.inject({
      method: 'GET',
      url: `/api/analysis-targets/${copy.analysisTargetId}`,
      headers: { 'x-test-user': 'save_as_owner' },
    });
    expect(copiedWorkspace.json()).toMatchObject({
      target: {
        sourceUrl: originalWorkspace.json().target.sourceUrl,
      },
      reviews: [{ sourceReviewId: 'stable-source-review-id' }],
      latestIngestion: {
        status: 'succeeded',
        receivedCount: 2,
        savedCount: 1,
        rejectedCount: 1,
      },
    });

    await connection.db
      .update(reviews)
      .set({ text: 'Changed only in the copy.' })
      .where(eq(reviews.analysisTargetId, copy.analysisTargetId));
    const sourceAfterReviewChange = await connection.db
      .select()
      .from(reviews)
      .where(eq(reviews.analysisTargetId, targetId));
    expect(sourceAfterReviewChange[0]?.text).toBe('Original persisted review.');

    const renamedCopy = await app.inject({
      method: 'PATCH',
      url: `/api/analyses/${copy.id}`,
      headers: { 'x-test-user': 'save_as_owner' },
      payload: { name: 'Renamed copy' },
    });
    expect(renamedCopy.statusCode).toBe(200);
    const originalAfterRename = await app.inject({
      method: 'GET',
      url: `/api/analyses/${sourceAnalysisId}`,
      headers: { 'x-test-user': 'save_as_owner' },
    });
    expect(originalAfterRename.json()).toMatchObject({
      analysis: { name: 'Original cafe analysis' },
    });

    const refreshedCopy = await app.inject({
      method: 'POST',
      url: `/api/analysis-targets/${copy.analysisTargetId}/ingestions`,
      headers: { 'x-test-user': 'save_as_owner' },
      payload: {},
    });
    expect(refreshedCopy.statusCode).toBe(201);
    const originalAfterRefresh = await app.inject({
      method: 'GET',
      url: `/api/analysis-targets/${targetId}`,
      headers: { 'x-test-user': 'save_as_owner' },
    });
    expect(originalAfterRefresh.json().latestIngestion).toMatchObject({
      receivedCount: 2,
      savedCount: 1,
      rejectedCount: 1,
    });

    const deleteCopy = await app.inject({
      method: 'DELETE',
      url: `/api/analysis-targets/${copy.analysisTargetId}`,
      headers: { 'x-test-user': 'save_as_owner' },
    });
    expect(deleteCopy.statusCode).toBe(204);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/analysis-targets/${targetId}`,
          headers: { 'x-test-user': 'save_as_owner' },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/api/analyses/${sourceAnalysisId}`,
          headers: { 'x-test-user': 'save_as_owner' },
        })
      ).statusCode,
    ).toBe(200);
  });

  it('rolls back all copied rows if creating the saved-analysis record fails', async () => {
    const targetId = await createTarget('rollback_owner');
    const savedResponse = await app.inject({
      method: 'POST',
      url: '/api/analyses',
      headers: { 'x-test-user': 'rollback_owner' },
      payload: { name: 'Rollback source', analysisTargetId: targetId },
    });
    const sourceAnalysisId = savedResponse.json<{ analysis: { id: string } }>()
      .analysis.id;
    await connection.db.insert(reviews).values({
      analysisTargetId: targetId,
      text: 'Persisted before the copy.',
      rating: 3,
      sourceReviewId: 'rollback-source-review',
    });

    await connection.db.execute(
      sql.raw(`
        CREATE OR REPLACE FUNCTION test_fail_save_as_insert()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        BEGIN
          IF NEW.name = 'rollback-copy' THEN
            RAISE EXCEPTION 'forced Save As failure';
          END IF;
          RETURN NEW;
        END;
        $$
      `),
    );
    await connection.db.execute(
      sql.raw(`
        CREATE TRIGGER test_fail_save_as_insert_trigger
        BEFORE INSERT ON saved_analyses
        FOR EACH ROW EXECUTE FUNCTION test_fail_save_as_insert()
      `),
    );

    try {
      const failedCopy = await app.inject({
        method: 'POST',
        url: `/api/analyses/${sourceAnalysisId}/save-as`,
        headers: { 'x-test-user': 'rollback_owner' },
        payload: { name: 'rollback-copy' },
      });
      expect(failedCopy.statusCode).toBe(500);
      expect(
        await connection.db
          .select()
          .from(analysisTargets)
          .where(eq(analysisTargets.ownerId, 'rollback_owner')),
      ).toHaveLength(1);
      expect(
        await connection.db
          .select()
          .from(reviews)
          .where(eq(reviews.analysisTargetId, targetId)),
      ).toHaveLength(1);
      expect(
        await connection.db
          .select()
          .from(savedAnalyses)
          .where(eq(savedAnalyses.ownerId, 'rollback_owner')),
      ).toHaveLength(1);
    } finally {
      await connection.db.execute(
        sql.raw(
          'DROP TRIGGER IF EXISTS test_fail_save_as_insert_trigger ON saved_analyses',
        ),
      );
      await connection.db.execute(
        sql.raw('DROP FUNCTION IF EXISTS test_fail_save_as_insert()'),
      );
    }
  });
});
