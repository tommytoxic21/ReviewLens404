import 'dotenv/config';
import { resolve } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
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
import { analysisTargets, ingestionAttempts, reviews } from '../db/schema.js';
import { registerApiRoutes } from './routes.js';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

if (!testDatabaseUrl) {
  throw new Error('TEST_DATABASE_URL is required to run API tests.');
}

if (testDatabaseUrl === process.env.DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must use a separate test database.');
}

describe('protected ReviewLens API', () => {
  let connection: DatabaseConnection;
  let app: FastifyInstance;
  const reviewSource = {
    fetchReviews: vi.fn().mockResolvedValue([
      {
        sourceReviewId: 'api-review-1',
        reviewText: 'Created only by server-side ingestion.',
        rating: 5,
      },
    ]),
  };

  beforeAll(async () => {
    connection = createDatabaseConnection(testDatabaseUrl);
    await migrate(connection.db, {
      migrationsFolder: resolve(process.cwd(), 'drizzle'),
    });
  });

  beforeEach(async () => {
    await connection.db.delete(analysisTargets);
    reviewSource.fetchReviews.mockClear();
    app = Fastify();
    app.decorateRequest('authenticationContext', null);
    await app.register(
      async (api) =>
        registerApiRoutes(api, {
          database: connection.db,
          reviewSource,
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

  it('rejects unauthenticated access without returning protected data', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/analysis-targets',
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: 'Authentication required.' });
    expect(response.body).not.toContain('targets');
  });

  it('derives ownership from identity and denies every cross-user child operation', async () => {
    const createResponse = await app.inject({
      method: 'POST',
      url: '/api/analysis-targets',
      headers: { 'x-test-user': 'user_owner_a' },
      payload: {
        entityName: 'Owner A Restaurant',
        platform: 'google',
        sourceUrl: 'https://www.google.com/maps/place/Owner+A+Restaurant',
        ownerId: 'user_owner_b',
      },
    });
    expect(createResponse.statusCode).toBe(201);
    const targetId = createResponse.json<{ target: { id: string } }>().target
      .id;

    const crossUserRead = await app.inject({
      method: 'GET',
      url: `/api/analysis-targets/${targetId}`,
      headers: { 'x-test-user': 'user_owner_b' },
    });
    const crossUserIngestion = await app.inject({
      method: 'POST',
      url: `/api/analysis-targets/${targetId}/ingestions`,
      headers: { 'x-test-user': 'user_owner_b' },
    });
    const clientReviewCreation = await app.inject({
      method: 'POST',
      url: `/api/analysis-targets/${targetId}/reviews`,
      headers: { 'x-test-user': 'user_owner_b' },
      payload: { reviewText: 'Fabricated review', rating: 5 },
    });

    expect(crossUserRead.statusCode).toBe(404);
    expect(crossUserIngestion.statusCode).toBe(404);
    expect(clientReviewCreation.statusCode).toBe(404);
    expect(reviewSource.fetchReviews).not.toHaveBeenCalled();

    const crossUserList = await app.inject({
      method: 'GET',
      url: '/api/analysis-targets',
      headers: { 'x-test-user': 'user_owner_b' },
    });
    expect(crossUserList.json()).toEqual({ targets: [] });

    const ownerIngestion = await app.inject({
      method: 'POST',
      url: `/api/analysis-targets/${targetId}/ingestions`,
      headers: { 'x-test-user': 'user_owner_a' },
    });
    expect(ownerIngestion.statusCode).toBe(201);
    expect(reviewSource.fetchReviews).toHaveBeenCalledOnce();
    expect(reviewSource.fetchReviews.mock.calls[0]?.[0]).toMatchObject({
      id: targetId,
      ownerId: 'user_owner_a',
      sourceUrl: 'https://www.google.com/maps/place/Owner+A+Restaurant',
    });

    const ownerWorkspace = await app.inject({
      method: 'GET',
      url: `/api/analysis-targets/${targetId}`,
      headers: { 'x-test-user': 'user_owner_a' },
    });
    expect(ownerWorkspace.statusCode).toBe(200);
    expect(ownerWorkspace.json()).toMatchObject({
      reviews: [
        {
          analysisTargetId: targetId,
          reviewText: 'Created only by server-side ingestion.',
          rating: 5,
        },
      ],
      latestIngestion: {
        analysisTargetId: targetId,
        status: 'succeeded',
      },
    });
  });

  it('S3-009–012: refresh keeps cumulative reviews and failed refresh cannot corrupt them', async () => {
    const headers = { 'x-test-user': 'refresh_api_owner' };
    const created = await app.inject({
      method: 'POST',
      url: '/api/analysis-targets',
      headers,
      payload: {
        entityName: 'Cumulative Cafe',
        platform: 'google',
        sourceUrl: 'https://www.google.com/maps/place/Cumulative+Cafe',
      },
    });
    expect(created.statusCode).toBe(201);
    const targetId = created.json<{ target: { id: string } }>().target.id;
    const analysis = await app.inject({
      method: 'POST',
      url: '/api/analyses',
      headers,
      payload: { name: 'My cafe', analysisTargetId: targetId },
    });
    expect(analysis.statusCode).toBe(201);
    const analysisId = analysis.json<{ analysis: { id: string } }>().analysis
      .id;

    reviewSource.fetchReviews
      .mockResolvedValueOnce([
        { sourceReviewId: 'a', reviewText: 'Original A', rating: 4 },
        { sourceReviewId: 'b', reviewText: 'Original B', rating: 5 },
      ])
      .mockResolvedValueOnce([
        { sourceReviewId: 'a', reviewText: 'Updated A', rating: 5 },
        { sourceReviewId: 'c', reviewText: 'New C', rating: 3 },
      ])
      .mockRejectedValueOnce(new Error('Temporary provider failure'));

    const refresh = () =>
      app.inject({
        method: 'POST',
        url: `/api/analysis-targets/${targetId}/ingestions`,
        headers,
        payload: {},
      });
    expect((await refresh()).statusCode).toBe(201);
    const refreshed = await refresh();
    expect(refreshed.statusCode).toBe(201);
    expect(refreshed.json()).toMatchObject({
      attempt: { status: 'succeeded', savedCount: 1 },
      updatedCount: 1,
      dataset: { reviewCount: 3 },
    });
    const workspaceUrl = `/api/analyses/${analysisId}/workspace`;
    const current = await app.inject({
      method: 'GET',
      url: workspaceUrl,
      headers,
    });
    expect(current.statusCode).toBe(200);
    expect(current.json()).toMatchObject({
      reviewCount: 3,
      averageRating: 13 / 3,
    });
    expect(current.json().reviews).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceReviewId: 'a',
          reviewText: 'Updated A',
          rating: 5,
        }),
        expect.objectContaining({
          sourceReviewId: 'b',
          reviewText: 'Original B',
          rating: 5,
        }),
        expect.objectContaining({
          sourceReviewId: 'c',
          reviewText: 'New C',
          rating: 3,
        }),
      ]),
    );
    const failed = await refresh();
    expect(failed.statusCode).toBe(422);
    const stillCurrent = await app.inject({
      method: 'GET',
      url: workspaceUrl,
      headers,
    });
    expect(stillCurrent.json().reviews).toEqual(current.json().reviews);
    expect(stillCurrent.json()).toMatchObject({
      reviewCount: 3,
      latestIngestion: { status: 'failed' },
    });
    const otherUser = await app.inject({
      method: 'POST',
      url: `/api/analysis-targets/${targetId}/ingestions`,
      headers: { 'x-test-user': 'someone_else' },
      payload: {},
    });
    expect(otherUser.statusCode).toBe(404);
    expect(reviewSource.fetchReviews).toHaveBeenCalledTimes(3);
  });

  it('deletes an owned place and cascades to its reviews and ingestion history', async () => {
    const createResponse = await app.inject({
      method: 'POST',
      url: '/api/analysis-targets',
      headers: { 'x-test-user': 'user_owner_a' },
      payload: {
        entityName: 'Place to delete',
        platform: 'google',
        sourceUrl: 'https://www.google.com/maps/place/Test',
      },
    });
    expect(createResponse.statusCode).toBe(201);
    const targetId = createResponse.json<{ target: { id: string } }>().target
      .id;

    const ingestionResponse = await app.inject({
      method: 'POST',
      url: `/api/analysis-targets/${targetId}/ingestions`,
      headers: { 'x-test-user': 'user_owner_a' },
    });
    expect(ingestionResponse.statusCode).toBe(201);

    const unauthorizedDelete = await app.inject({
      method: 'DELETE',
      url: `/api/analysis-targets/${targetId}`,
      headers: { 'x-test-user': 'user_owner_b' },
    });
    expect(unauthorizedDelete.statusCode).toBe(404);

    const ownerDelete = await app.inject({
      method: 'DELETE',
      url: `/api/analysis-targets/${targetId}`,
      headers: { 'x-test-user': 'user_owner_a' },
    });
    expect(ownerDelete.statusCode).toBe(204);
    expect(ownerDelete.body).toBe('');

    expect(
      await connection.db
        .select()
        .from(analysisTargets)
        .where(eq(analysisTargets.id, targetId)),
    ).toHaveLength(0);
    expect(
      await connection.db
        .select()
        .from(reviews)
        .where(eq(reviews.analysisTargetId, targetId)),
    ).toHaveLength(0);
    expect(
      await connection.db
        .select()
        .from(ingestionAttempts)
        .where(eq(ingestionAttempts.analysisTargetId, targetId)),
    ).toHaveLength(0);

    const deletedAgain = await app.inject({
      method: 'DELETE',
      url: `/api/analysis-targets/${targetId}`,
      headers: { 'x-test-user': 'user_owner_a' },
    });
    expect(deletedAgain.statusCode).toBe(404);
  });
});
