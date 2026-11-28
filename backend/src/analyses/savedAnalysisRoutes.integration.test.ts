import 'dotenv/config';
import { resolve } from 'node:path';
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
import { analysisTargets, reviews } from '../db/schema.js';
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
      answer: `${context.targetName}: ${context.reviews.length} reviews`,
    })),
  };

  beforeAll(async () => {
    connection = createDatabaseConnection(testDatabaseUrl);
    await migrate(connection.db, {
      migrationsFolder: resolve(process.cwd(), 'drizzle'),
    });
  });

  beforeEach(async () => {
    await connection.db.delete(analysisTargets);
    app = Fastify();
    app.decorateRequest('authenticationContext', null);
    await app.register(
      async (api) =>
        registerApiRoutes(api, {
          database: connection.db,
          reviewSource: { fetchReviews: vi.fn().mockResolvedValue([]) },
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
});
