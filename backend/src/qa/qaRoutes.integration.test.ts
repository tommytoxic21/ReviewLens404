import 'dotenv/config';
import { eq } from 'drizzle-orm';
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

import { registerApiRoutes } from '../api/routes.js';
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from '../db/client.js';
import {
  analysisTargets,
  reviews,
  qaHistory,
  ingestionAttempts,
  savedAnalyses,
} from '../db/schema.js';
import { ReviewQaError } from './qaService.js';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl)
  throw new Error(
    'TEST_DATABASE_URL is required to run Q&A integration tests.',
  );
if (testDatabaseUrl === process.env.DATABASE_URL)
  throw new Error('TEST_DATABASE_URL must use a separate test database.');

describe('S2-010..012 authenticated Q&A database integration', () => {
  let connection: DatabaseConnection;
  let app: FastifyInstance;
  const answer = vi.fn();
  const reviewSource = { fetchReviews: vi.fn() };
  const owner = { 'x-test-user': 'user-qa-owner' };
  const stranger = { 'x-test-user': 'user-qa-stranger' };
  let firstTargetId: string;
  let secondTargetId: string;
  let strangersTargetId: string;

  beforeAll(async () => {
    connection = createDatabaseConnection(testDatabaseUrl);
    await migrate(connection.db, {
      migrationsFolder: resolve(process.cwd(), 'drizzle'),
    });
  });

  beforeEach(async () => {
    await connection.db.delete(analysisTargets);
    answer.mockReset();
    reviewSource.fetchReviews.mockReset();
    answer.mockImplementation(
      async (
        _question: string,
        context: { reviews: Array<{ id: string; text: string }> },
      ) => ({
        status: 'answered',
        supportingReviewIds: context.reviews.map((review) => review.id),
        answer: `Evidence: ${context.reviews.map((r) => r.text).join(' | ')}`,
      }),
    );
    const [first, second, other] = await connection.db
      .insert(analysisTargets)
      .values([
        {
          ownerId: 'user-qa-owner',
          entityName: 'First Coffee',
          platform: 'google',
          sourceUrl: 'https://maps.google.com/a',
        },
        {
          ownerId: 'user-qa-owner',
          entityName: 'Second Coffee',
          platform: 'google',
          sourceUrl: 'https://maps.google.com/b',
        },
        {
          ownerId: 'user-qa-stranger',
          entityName: 'Other Coffee',
          platform: 'google',
          sourceUrl: 'https://maps.google.com/c',
        },
      ])
      .returning();
    firstTargetId = first!.id;
    secondTargetId = second!.id;
    strangersTargetId = other!.id;
    await connection.db.insert(reviews).values([
      {
        analysisTargetId: firstTargetId,
        text: 'Unique battery life complaint',
        rating: 2,
      },
      {
        analysisTargetId: secondTargetId,
        text: 'Unique friendly customer service praise',
        rating: 5,
      },
      {
        analysisTargetId: strangersTargetId,
        text: 'PRIVATE USER B SECRET',
        rating: 1,
      },
    ]);
    app = Fastify({ logger: false });
    app.decorateRequest('authenticationContext', null);
    app.setErrorHandler((error, _request, reply) => {
      const code =
        'statusCode' in error && typeof error.statusCode === 'number'
          ? error.statusCode
          : 500;
      return reply.code(code).send({ error: error.message });
    });
    await app.register(
      async (api) =>
        registerApiRoutes(api, {
          database: connection.db,
          reviewSource,
          qaModel: { answer },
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

  function ask(targetId: string, headers = owner) {
    return app.inject({
      method: 'POST',
      url: `/api/analysis-targets/${targetId}/questions`,
      headers,
      payload: { question: 'What do reviews say?' },
    });
  }

  it('ingests persisted reviews and uses them for owned-target Q&A', async () => {
    const [target] = await connection.db
      .insert(analysisTargets)
      .values({
        ownerId: 'user-qa-owner',
        entityName: 'Ingested Coffee',
        platform: 'google',
        sourceUrl: 'https://maps.google.com/ingested',
      })
      .returning();
    const targetId = target!.id;
    reviewSource.fetchReviews.mockResolvedValue([
      {
        sourceReviewId: 'ingested-review',
        reviewText: 'Persisted review praises the quiet patio',
        rating: 5,
      },
      {
        sourceReviewId: 'rejected-review',
        reviewText: 'This invalid rating must not be stored',
        rating: 6,
      },
    ]);

    const emptyTargetResponse = await ask(targetId);
    expect(emptyTargetResponse.statusCode).toBe(409);
    expect(answer).not.toHaveBeenCalled();

    const ingestion = await app.inject({
      method: 'POST',
      url: `/api/analysis-targets/${targetId}/ingestions`,
      headers: owner,
    });
    expect(ingestion.statusCode).toBe(201);
    expect(ingestion.json().attempt).toMatchObject({
      analysisTargetId: targetId,
      status: 'succeeded',
      receivedCount: 2,
      savedCount: 1,
      rejectedCount: 1,
    });
    expect(reviewSource.fetchReviews).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        id: targetId,
        ownerId: 'user-qa-owner',
      }),
    );

    const persistedTarget = await app.inject({
      method: 'GET',
      url: `/api/analysis-targets/${targetId}`,
      headers: owner,
    });
    expect(persistedTarget.statusCode).toBe(200);
    expect(persistedTarget.json()).toMatchObject({
      reviews: [
        {
          analysisTargetId: targetId,
          reviewText: 'Persisted review praises the quiet patio',
          rating: 5,
        },
      ],
      latestIngestion: {
        status: 'succeeded',
        receivedCount: 2,
        savedCount: 1,
        rejectedCount: 1,
      },
    });

    const response = await ask(targetId);
    expect(response.statusCode).toBe(200);
    expect(response.json().answer).toContain(
      'Persisted review praises the quiet patio',
    );
    expect(answer).toHaveBeenCalledOnce();
    expect(answer.mock.calls[0]?.[1]).toMatchObject({
      targetId,
      targetName: 'Ingested Coffee',
      totalReviewCount: 1,
      reviews: [
        expect.objectContaining({
          text: 'Persisted review praises the quiet patio',
        }),
      ],
    });
    const context = JSON.stringify(answer.mock.calls[0]?.[1]);
    expect(context).not.toContain('invalid rating');
    expect(context).not.toContain('Unique battery life complaint');
    expect(context).not.toContain('PRIVATE USER B SECRET');
  });

  it('S3-013: returns persisted supporting reviews and restores the exact evidence from history', async () => {
    const [selected] = await connection.db
      .insert(reviews)
      .values({
        analysisTargetId: firstTargetId,
        text: '  A second customer reports a short battery life.  ',
        rating: 2,
        sourceReviewId: 'provider-battery-2',
        reviewerName: 'Persisted reviewer',
        reviewDate: '2026-11-30',
        reviewUrl: 'https://example.com/reviews/battery-2',
        sourceMetadata: { private: 'must not be returned' },
      })
      .returning();
    const dataset = await connection.db.select().from(reviews);
    const first = dataset.find(
      (review) =>
        review.analysisTargetId === firstTargetId && review.id !== selected!.id,
    )!;
    const otherTarget = dataset.find(
      (review) => review.analysisTargetId === secondTargetId,
    )!;
    const privateReview = dataset.find(
      (review) => review.analysisTargetId === strangersTargetId,
    )!;
    answer.mockResolvedValue({
      status: 'answered',
      answer: 'Two reviewers report limited battery life.',
      supportingReviewIds: [
        privateReview.id,
        otherTarget.id,
        'invented-id',
        selected!.id,
        selected!.id,
        first.id,
      ],
      evidence: [
        { text: 'Invented quotation', reviewerName: 'Invented reviewer' },
      ],
    });

    const response = await ask(firstTargetId);
    expect(response.statusCode).toBe(200);
    expect(response.json().supportingReviews).toEqual(
      [selected!, first].map((review) => ({
        id: review.id,
        analysisTargetId: firstTargetId,
        text: review.text,
        rating: review.rating,
        reviewedAt: review.reviewDate,
        sourceReviewId: review.sourceReviewId,
        reviewerName: review.reviewerName,
        reviewUrl: review.reviewUrl,
      })),
    );
    expect(response.json()).toEqual({
      supportingReviews: response.json().supportingReviews,
      status: 'answered',
      answer: 'Two reviewers report limited battery life.',
      reviewsUsed: 2,
      totalReviews: 2,
      evidence: [selected!, first].map((review) => ({
        id: review.id,
        analysisTargetId: firstTargetId,
        text: review.text.trim(),
        rating: review.rating,
        reviewedAt: review.reviewDate,
        sourceReviewId: review.sourceReviewId,
        reviewerName: review.reviewerName,
        reviewUrl: review.reviewUrl,
      })),
    });
    expect(response.body).not.toContain('PRIVATE USER B SECRET');
    expect(response.body).not.toContain('sourceMetadata');
    const restored = await app.inject({
      method: 'GET',
      url: `/api/analysis-targets/${firstTargetId}/questions`,
      headers: owner,
    });
    expect(restored.statusCode).toBe(200);
    expect(restored.json().history[0].response).toEqual(response.json());
  });

  it('S3-013: does not return or save an answer supported only by another target', async () => {
    const dataset = await connection.db.select().from(reviews);
    answer.mockResolvedValue({
      status: 'answered',
      answer: 'Unverifiable answer.',
      supportingReviewIds: dataset
        .filter((review) => review.analysisTargetId !== firstTargetId)
        .map((review) => review.id),
    });
    const response = await ask(firstTargetId);
    expect(response.statusCode).toBe(502);
    expect(response.body).not.toContain('Unverifiable answer');
    expect(await connection.db.select().from(qaHistory)).toEqual([]);
  });

  it('S3-013: bounds excerpts to persisted text supplied in the context', async () => {
    const longText = 'A detailed battery review. '.repeat(100);
    const [selected] = await connection.db
      .insert(reviews)
      .values({
        analysisTargetId: firstTargetId,
        text: longText,
        rating: 3,
      })
      .returning();
    answer.mockResolvedValue({
      status: 'answered',
      answer: 'A reviewer discusses the battery.',
      supportingReviewIds: [selected!.id],
    });
    const response = await ask(firstTargetId);
    expect(response.statusCode).toBe(200);
    expect(response.json().evidence).toHaveLength(1);
    expect(response.json().evidence[0].text).toBe(longText.slice(0, 1500));
    expect(response.json().supportingReviews[0].text).toBe(longText);
    expect(response.json().evidence[0].text).toBe(
      answer.mock.calls[0]![1].reviews.find(
        (review: { id: string }) => review.id === selected!.id,
      ).text,
    );
  });

  it('S3-014: persists the selected larger set and flags changed or removed reviews without rewriting history', async () => {
    const selected = await connection.db
      .insert(reviews)
      .values(
        Array.from({ length: 7 }, (_, index) => ({
          analysisTargetId: firstTargetId,
          sourceReviewId: `support-${index}`,
          text:
            `Service review ${index}. ` +
            'Detailed customer experience. '.repeat(70),
          rating: 3,
          reviewerName: `Reviewer ${index}`,
          reviewDate: null,
        })),
      )
      .returning();
    const all = await connection.db.select().from(reviews);
    const foreign = all.find(
      (review) => review.analysisTargetId === strangersTargetId,
    )!;
    answer.mockResolvedValue({
      status: 'answered',
      answer: 'Several customers describe the service.',
      supportingReviewIds: [
        ...selected.slice(0, 5).map((review) => review.id),
        foreign.id,
        'invented',
        selected[0]!.id,
        selected[5]!.id,
      ],
    });
    const response = await ask(firstTargetId);
    expect(response.statusCode).toBe(200);
    const result = response.json();
    expect(result.evidence).toHaveLength(5);
    expect(result.supportingReviews).toHaveLength(6);
    expect(
      result.supportingReviews.map((review: { id: string }) => review.id),
    ).toEqual(selected.slice(0, 6).map((review) => review.id));
    expect(result.supportingReviews[0].text).toBe(selected[0]!.text);
    expect(result.evidence[0].text).toBe(selected[0]!.text.slice(0, 1500));
    expect(result.totalReviews).toBe(8);
    expect(response.body).not.toContain('PRIVATE USER B SECRET');
    expect(response.body).not.toContain(selected[6]!.id);
    const savedBefore = await connection.db.select().from(qaHistory);
    expect(savedBefore[0]!.response).toEqual(result);

    // Re-ingestion updates the existing source review, retaining its identity.
    reviewSource.fetchReviews.mockResolvedValue([
      {
        sourceReviewId: 'support-0',
        reviewText: 'Updated service experience.',
        rating: 4,
      },
    ]);
    const ingestion = await app.inject({
      method: 'POST',
      url: `/api/analysis-targets/${firstTargetId}/ingestions`,
      headers: owner,
      payload: {},
    });
    expect(ingestion.statusCode).toBe(201);
    await connection.db.delete(reviews).where(eq(reviews.id, selected[1]!.id));
    const restored = await app.inject({
      method: 'GET',
      url: `/api/analysis-targets/${firstTargetId}/questions`,
      headers: owner,
    });
    expect(restored.statusCode).toBe(200);
    const snapshots = restored.json().history[0].response.supportingReviews;
    expect(snapshots[0]).toEqual({
      ...result.supportingReviews[0],
      availability: 'changed',
    });
    expect(snapshots[1]).toEqual({
      ...result.supportingReviews[1],
      availability: 'unavailable',
    });
    expect(snapshots.slice(2)).toEqual(result.supportingReviews.slice(2));
    expect(await connection.db.select().from(qaHistory)).toEqual(savedBefore);
    expect(answer).toHaveBeenCalledOnce();
  });

  it('uses only the selected target and replaces evidence after a switch', async () => {
    const a = await ask(firstTargetId);
    expect(a.statusCode).toBe(200);
    expect(a.json().answer).toContain('battery life complaint');
    expect(a.json().answer).not.toContain('customer service');
    expect(answer.mock.calls[0]?.[1]).toMatchObject({
      targetId: firstTargetId,
      targetName: 'First Coffee',
      totalReviewCount: 1,
      reviews: [
        expect.objectContaining({ text: 'Unique battery life complaint' }),
      ],
    });

    const b = await ask(secondTargetId);
    expect(b.statusCode).toBe(200);
    expect(b.json().answer).toContain('friendly customer service');
    expect(b.json().answer).not.toContain('battery life');
    expect(answer.mock.calls[1]?.[1]).toMatchObject({
      targetId: secondTargetId,
      targetName: 'Second Coffee',
      totalReviewCount: 1,
      reviews: [
        expect.objectContaining({
          text: 'Unique friendly customer service praise',
        }),
      ],
    });
    const firstContext = JSON.stringify(answer.mock.calls[0]?.[1]);
    const secondContext = JSON.stringify(answer.mock.calls[1]?.[1]);
    expect(firstContext).not.toContain('Unique friendly customer service');
    expect(secondContext).not.toContain('Unique battery life');
    expect(`${firstContext}${secondContext}`).not.toContain(
      'PRIVATE USER B SECRET',
    );
  });

  it('rejects cross-user access and never sends that user review data to OpenAI', async () => {
    const missing = await ask('00000000-0000-4000-8000-000000000000', stranger);
    expect(missing.statusCode).toBe(404);
    for (const response of [
      await ask(strangersTargetId),
      await ask(firstTargetId, stranger),
    ]) {
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual(missing.json());
      expect(response.json()).not.toHaveProperty('answer');
      expect(response.body).not.toContain('Unique battery life complaint');
      expect(response.body).not.toContain('PRIVATE USER B SECRET');
      expect(response.body).not.toContain('First Coffee');
      expect(response.body).not.toContain('Other Coffee');
    }
    const unauthenticated = await app.inject({
      method: 'POST',
      url: `/api/analysis-targets/${firstTargetId}/questions`,
      payload: { question: 'Anything?' },
    });
    expect(unauthenticated.statusCode).toBe(401);
    expect(unauthenticated.json()).not.toHaveProperty('answer');
    expect(unauthenticated.body).not.toContain('Unique battery life complaint');
    expect(answer).not.toHaveBeenCalled();
  });

  it('S2-016: ignores forged ownership and review context in the request body', async () => {
    const payload = {
      question: 'What do reviews say?',
      userId: 'user-qa-owner',
      ownerId: 'user-qa-owner',
      targetId: firstTargetId,
      target: { id: firstTargetId, name: 'Forged target', platform: 'yelp' },
      reviews: [{ text: 'CLIENT-SUPPLIED REVIEW', rating: 5 }],
      reviewSubset: [{ text: 'CLIENT-SUPPLIED REVIEW', rating: 5 }],
    };
    const denied = await app.inject({
      method: 'POST',
      url: `/api/analysis-targets/${firstTargetId}/questions`,
      headers: stranger,
      payload,
    });
    expect(denied.statusCode).toBe(404);
    expect(denied.body).not.toContain('Unique battery life complaint');
    expect(answer).not.toHaveBeenCalled();

    const allowed = await app.inject({
      method: 'POST',
      url: `/api/analysis-targets/${strangersTargetId}/questions`,
      headers: stranger,
      payload,
    });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json().status).toBe('answered');
    expect(answer).toHaveBeenCalledOnce();
    const context = answer.mock.calls[0]?.[1];
    expect(context).toMatchObject({
      targetId: strangersTargetId,
      targetName: 'Other Coffee',
      targetPlatform: 'google',
      totalReviewCount: 1,
      reviews: [expect.objectContaining({ text: 'PRIVATE USER B SECRET' })],
    });
    expect(allowed.json().answer).toContain('PRIVATE USER B SECRET');
    for (const serialized of [JSON.stringify(context), allowed.body]) {
      expect(serialized).not.toContain('Unique battery life complaint');
      expect(serialized).not.toContain(
        'Unique friendly customer service praise',
      );
      expect(serialized).not.toContain('CLIENT-SUPPLIED REVIEW');
      expect(serialized).not.toContain('Forged target');
    }
  });

  it.each(['not-started', 'failed', 'empty-result'])(
    'S2-020: declines an empty target after %s ingestion without invoking OpenAI',
    async (ingestionState) => {
      const [empty] = await connection.db
        .insert(analysisTargets)
        .values({
          ownerId: 'user-qa-owner',
          entityName: 'Empty Coffee',
          platform: 'google',
          sourceUrl: 'https://maps.google.com/empty',
        })
        .returning();
      if (ingestionState !== 'not-started') {
        if (ingestionState === 'failed') {
          reviewSource.fetchReviews.mockRejectedValue(
            new Error('Provider unavailable'),
          );
        } else {
          reviewSource.fetchReviews.mockResolvedValue([]);
        }
        const ingestion = await app.inject({
          method: 'POST',
          url: `/api/analysis-targets/${empty!.id}/ingestions`,
          headers: owner,
          payload: {},
        });
        expect(ingestion.statusCode).toBe(422);
      }
      const workspace = await app.inject({
        method: 'GET',
        url: `/api/analysis-targets/${empty!.id}`,
        headers: owner,
      });
      expect(workspace.statusCode).toBe(200);
      expect(workspace.json().reviews).toEqual([]);
      expect(workspace.json().latestIngestion?.status ?? null).toBe(
        ingestionState === 'not-started' ? null : 'failed',
      );
      const response = await ask(empty!.id);
      expect(response.statusCode).toBe(409);
      expect(response.json().error).toMatch(/No reviews/);
      expect(response.json().error).toMatch(/Ingest reviews before asking/);
      expect(response.json()).not.toHaveProperty('answer');
      expect(answer).not.toHaveBeenCalled();
    },
  );

  it('S2-020: retains the stored dataset for Q&A after a failed re-import', async () => {
    reviewSource.fetchReviews.mockRejectedValue(
      new Error('Provider unavailable'),
    );
    const ingestion = await app.inject({
      method: 'POST',
      url: `/api/analysis-targets/${firstTargetId}/ingestions`,
      headers: owner,
      payload: {},
    });
    expect(ingestion.statusCode).toBe(422);
    const workspace = await app.inject({
      method: 'GET',
      url: `/api/analysis-targets/${firstTargetId}`,
      headers: owner,
    });
    expect(workspace.statusCode).toBe(200);
    expect(workspace.json().latestIngestion.status).toBe('failed');
    expect(workspace.json().reviews).toHaveLength(1);
    const response = await ask(firstTargetId);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      status: 'answered',
      reviewsUsed: 1,
      totalReviews: workspace.json().reviews.length,
    });
    expect(answer).toHaveBeenCalledOnce();
    expect(answer.mock.calls[0]?.[1].reviews[0].text).toBe(
      workspace.json().reviews[0].reviewText,
    );
  });

  it('returns insufficient evidence from a controlled model response', async () => {
    answer.mockResolvedValue({
      status: 'insufficient_evidence',
      answer: 'Reviews do not mention parking safety.',
      supportingReviewIds: [],
    });
    const response = await ask(firstTargetId);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      status: 'insufficient_evidence',
      answer: 'Reviews do not mention parking safety.',
      evidence: [],
    });
  });

  it('returns a controlled provider failure without claiming an answer', async () => {
    answer.mockRejectedValue(
      new ReviewQaError(
        'The AI service could not answer the question right now.',
        502,
      ),
    );
    const response = await ask(firstTargetId);
    expect(response.statusCode).toBe(502);
    expect(response.json()).toEqual({
      error: 'The AI service could not answer the question right now.',
    });
    expect(answer).toHaveBeenCalledOnce();
  });

  it('S3-006: persists multiple questions and their complete responses', async () => {
    const first = await ask(firstTargetId);
    expect(first.statusCode).toBe(200);

    const second = await app.inject({
      method: 'POST',
      url: `/api/analysis-targets/${firstTargetId}/questions`,
      headers: owner,
      payload: { question: 'How is the service?' },
    });

    expect(second.statusCode).toBe(200);

    const history = await connection.db.select().from(qaHistory);

    expect(history).toHaveLength(2);

    expect(history).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          analysisTargetId: firstTargetId,
          question: 'What do reviews say?',
          response: first.json(),
          createdAt: expect.any(Date),
        }),
        expect.objectContaining({
          analysisTargetId: firstTargetId,
          question: 'How is the service?',
          response: second.json(),
          createdAt: expect.any(Date),
        }),
      ]),
    );

    expect(history[0]!.id).not.toBe(history[1]!.id);
  });

  it('S3-006: persists responses under the correct analysis targets', async () => {
    const first = await ask(firstTargetId);
    const second = await ask(secondTargetId);

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);

    const history = await connection.db.select().from(qaHistory);

    expect(history).toHaveLength(2);

    const firstHistory = history.find(
      (record) => record.analysisTargetId === firstTargetId,
    );

    const secondHistory = history.find(
      (record) => record.analysisTargetId === secondTargetId,
    );

    expect(firstHistory?.response).toEqual(first.json());
    expect(secondHistory?.response).toEqual(second.json());

    expect(firstHistory?.response.answer).toContain('battery life complaint');

    expect(secondHistory?.response.answer).toContain(
      'friendly customer service',
    );

    expect(firstHistory?.response.answer).not.toContain(
      'friendly customer service',
    );

    expect(secondHistory?.response.answer).not.toContain(
      'battery life complaint',
    );
  });

  it('S3-006: does not persist unauthorized or invalid questions', async () => {
    const unauthorized = await ask(firstTargetId, stranger);

    expect(unauthorized.statusCode).toBe(404);

    const unauthenticated = await app.inject({
      method: 'POST',
      url: `/api/analysis-targets/${firstTargetId}/questions`,
      payload: { question: 'How is the service?' },
    });

    expect(unauthenticated.statusCode).toBe(401);

    const invalid = await app.inject({
      method: 'POST',
      url: `/api/analysis-targets/${firstTargetId}/questions`,
      headers: owner,
      payload: { question: '   ' },
    });

    expect(invalid.statusCode).toBe(400);

    const history = await connection.db.select().from(qaHistory);

    expect(history).toEqual([]);
    expect(answer).not.toHaveBeenCalled();
  });

  it('S3-006: persists insufficient-evidence responses', async () => {
    answer.mockResolvedValue({
      status: 'insufficient_evidence',
      answer: 'Reviews do not mention parking safety.',
      supportingReviewIds: [],
    });

    const response = await ask(firstTargetId);

    expect(response.statusCode).toBe(200);

    const history = await connection.db.select().from(qaHistory);

    expect(history).toHaveLength(1);

    expect(history[0]).toMatchObject({
      analysisTargetId: firstTargetId,
      question: 'What do reviews say?',
      response: {
        status: 'insufficient_evidence',
        answer: 'Reviews do not mention parking safety.',
        reviewsUsed: 1,
        totalReviews: 1,
      },
    });

    expect(history[0]!.response).toEqual(response.json());
  });

  it('S3-006: preserves existing history without inserting failed AI responses', async () => {
    const successful = await ask(firstTargetId);

    expect(successful.statusCode).toBe(200);

    const beforeFailure = await connection.db.select().from(qaHistory);

    expect(beforeFailure).toHaveLength(1);

    answer.mockRejectedValue(new ReviewQaError('AI service unavailable.', 502));

    const failed = await ask(firstTargetId);

    expect(failed.statusCode).toBe(502);

    const afterFailure = await connection.db.select().from(qaHistory);

    expect(afterFailure).toEqual(beforeFailure);
  });

  it('S3-007: restores Q&A history in chronological order', async () => {
    const response = {
      status: 'answered' as const,
      answer: 'Example review response.',
      reviewsUsed: 1,
      totalReviews: 1,
    };

    await connection.db.insert(qaHistory).values([
      {
        analysisTargetId: firstTargetId,
        question: 'Third question',
        response,
        createdAt: new Date('2026-12-01T10:03:00Z'),
      },
      {
        analysisTargetId: firstTargetId,
        question: 'First question',
        response,
        createdAt: new Date('2026-12-01T10:01:00Z'),
      },
      {
        analysisTargetId: firstTargetId,
        question: 'Second question',
        response,
        createdAt: new Date('2026-12-01T10:02:00Z'),
      },
    ]);

    const result = await app.inject({
      method: 'GET',
      url: `/api/analysis-targets/${firstTargetId}/questions`,
      headers: owner,
    });

    expect(result.statusCode).toBe(200);

    const history = result.json().history;

    expect(history).toHaveLength(3);

    expect(
      history.map((record: { question: string }) => record.question),
    ).toEqual(['First question', 'Second question', 'Third question']);

    expect(history[0]).toMatchObject({
      analysisTargetId: firstTargetId,
      question: 'First question',
      response,
      createdAt: '2026-12-01T10:01:00.000Z',
    });

    expect(answer).not.toHaveBeenCalled();
  });

  it('S3-007: restores only the selected target history when switching A to B and back to A', async () => {
    const first = await app.inject({
      method: 'POST',
      url: `/api/analysis-targets/${firstTargetId}/questions`,
      headers: owner,
      payload: { question: 'What about battery life?' },
    });

    const second = await app.inject({
      method: 'POST',
      url: `/api/analysis-targets/${secondTargetId}/questions`,
      headers: owner,
      payload: { question: 'How is customer service?' },
    });

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);

    const firstHistory = await app.inject({
      method: 'GET',
      url: `/api/analysis-targets/${firstTargetId}/questions`,
      headers: owner,
    });

    const secondHistory = await app.inject({
      method: 'GET',
      url: `/api/analysis-targets/${secondTargetId}/questions`,
      headers: owner,
    });

    const restoredFirstHistory = await app.inject({
      method: 'GET',
      url: `/api/analysis-targets/${firstTargetId}/questions`,
      headers: owner,
    });

    expect(firstHistory.statusCode).toBe(200);
    expect(secondHistory.statusCode).toBe(200);
    expect(restoredFirstHistory.statusCode).toBe(200);

    expect(firstHistory.json().history).toHaveLength(1);
    expect(secondHistory.json().history).toHaveLength(1);

    expect(firstHistory.json().history[0]).toMatchObject({
      analysisTargetId: firstTargetId,
      question: 'What about battery life?',
      response: first.json(),
    });

    expect(secondHistory.json().history[0]).toMatchObject({
      analysisTargetId: secondTargetId,
      question: 'How is customer service?',
      response: second.json(),
    });

    expect(firstHistory.body).not.toContain('How is customer service?');

    expect(secondHistory.body).not.toContain('What about battery life?');

    expect(restoredFirstHistory.json()).toEqual(firstHistory.json());

    expect(answer).toHaveBeenCalledTimes(2);
  });

  it('S3-007: returns empty history for an owned target without saved questions', async () => {
    const result = await app.inject({
      method: 'GET',
      url: `/api/analysis-targets/${firstTargetId}/questions`,
      headers: owner,
    });

    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual({ history: [] });
    expect(answer).not.toHaveBeenCalled();
  });

  it('S3-007: prevents unauthenticated and cross-user history access', async () => {
    const saved = await ask(firstTargetId);
    expect(saved.statusCode).toBe(200);

    const unauthorized = await app.inject({
      method: 'GET',
      url: `/api/analysis-targets/${firstTargetId}/questions`,
      headers: stranger,
    });

    const nonexistent = await app.inject({
      method: 'GET',
      url: '/api/analysis-targets/00000000-0000-4000-8000-000000000000/questions',
      headers: stranger,
    });

    const unauthenticated = await app.inject({
      method: 'GET',
      url: `/api/analysis-targets/${firstTargetId}/questions`,
    });

    expect(unauthorized.statusCode).toBe(404);
    expect(nonexistent.statusCode).toBe(404);
    expect(unauthenticated.statusCode).toBe(401);

    expect(unauthorized.json()).toEqual(nonexistent.json());

    expect(unauthorized.json()).not.toHaveProperty('history');
    expect(unauthenticated.json()).not.toHaveProperty('history');

    expect(unauthorized.body).not.toContain('Unique battery life complaint');

    expect(answer).toHaveBeenCalledOnce();
  });

  it('S3-007: rejects invalid target identifiers when retrieving history', async () => {
    const result = await app.inject({
      method: 'GET',
      url: '/api/analysis-targets/invalid-id/questions',
      headers: owner,
    });

    expect(result.statusCode).toBe(400);

    expect(result.json()).toEqual({
      error: 'Analysis target ID is invalid.',
    });

    expect(answer).not.toHaveBeenCalled();
  });

  it('S3-008: permanently clears the selected target Q&A history', async () => {
    const first = await ask(firstTargetId);
    const second = await ask(firstTargetId);

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);

    const before = await connection.db.select().from(qaHistory);

    expect(before).toHaveLength(2);

    const cleared = await app.inject({
      method: 'DELETE',
      url: `/api/analysis-targets/${firstTargetId}/questions`,
      headers: owner,
    });

    expect(cleared.statusCode).toBe(204);
    expect(cleared.body).toBe('');

    const after = await connection.db.select().from(qaHistory);

    expect(after).toEqual([]);

    const restored = await app.inject({
      method: 'GET',
      url: `/api/analysis-targets/${firstTargetId}/questions`,
      headers: owner,
    });

    expect(restored.statusCode).toBe(200);
    expect(restored.json()).toEqual({ history: [] });

    expect(answer).toHaveBeenCalledTimes(2);
  });

  it('S3-008: preserves history belonging to other targets and users', async () => {
    expect((await ask(firstTargetId)).statusCode).toBe(200);
    expect((await ask(secondTargetId)).statusCode).toBe(200);

    expect((await ask(strangersTargetId, stranger)).statusCode).toBe(200);

    const before = await connection.db.select().from(qaHistory);

    expect(before).toHaveLength(3);

    const cleared = await app.inject({
      method: 'DELETE',
      url: `/api/analysis-targets/${firstTargetId}/questions`,
      headers: owner,
    });

    expect(cleared.statusCode).toBe(204);

    const after = await connection.db.select().from(qaHistory);

    expect(after).toHaveLength(2);

    const remaining = before.filter(
      (record) => record.analysisTargetId !== firstTargetId,
    );

    expect(after).toEqual(expect.arrayContaining(remaining));

    expect(
      after.some((record) => record.analysisTargetId === firstTargetId),
    ).toBe(false);
  });

  it('S3-008: preserves targets, reviews, saved analyses, and ingestion history', async () => {
    await connection.db.insert(savedAnalyses).values({
      ownerId: 'user-qa-owner',
      name: 'Saved Coffee Analysis',
      sourceUrl: 'https://maps.google.com/a',
      analysisTargetId: firstTargetId,
    });

    reviewSource.fetchReviews.mockResolvedValue([
      {
        sourceReviewId: 'clear-history-test-review',
        reviewText: 'Customers appreciate the coffee.',
        rating: 5,
      },
    ]);

    const ingestion = await app.inject({
      method: 'POST',
      url: `/api/analysis-targets/${firstTargetId}/ingestions`,
      headers: owner,
      payload: {},
    });

    expect(ingestion.statusCode).toBe(201);

    expect((await ask(firstTargetId)).statusCode).toBe(200);

    const targetsBefore = await connection.db.select().from(analysisTargets);

    const reviewsBefore = await connection.db.select().from(reviews);

    const analysesBefore = await connection.db.select().from(savedAnalyses);

    const ingestionsBefore = await connection.db
      .select()
      .from(ingestionAttempts);

    expect(analysesBefore).toHaveLength(1);
    expect(ingestionsBefore).toHaveLength(1);

    const cleared = await app.inject({
      method: 'DELETE',
      url: `/api/analysis-targets/${firstTargetId}/questions`,
      headers: owner,
    });

    expect(cleared.statusCode).toBe(204);

    const targetsAfter = await connection.db.select().from(analysisTargets);

    const reviewsAfter = await connection.db.select().from(reviews);

    const analysesAfter = await connection.db.select().from(savedAnalyses);

    const ingestionsAfter = await connection.db
      .select()
      .from(ingestionAttempts);

    expect(targetsAfter).toHaveLength(targetsBefore.length);
    expect(targetsAfter).toEqual(expect.arrayContaining(targetsBefore));

    expect(reviewsAfter).toHaveLength(reviewsBefore.length);
    expect(reviewsAfter).toEqual(expect.arrayContaining(reviewsBefore));

    expect(analysesAfter).toEqual(analysesBefore);
    expect(ingestionsAfter).toEqual(ingestionsBefore);

    const historyAfter = await connection.db.select().from(qaHistory);

    expect(historyAfter).toEqual([]);
  });

  it('S3-008: rejects unauthorized and invalid history deletion requests', async () => {
    expect((await ask(firstTargetId)).statusCode).toBe(200);

    const before = await connection.db.select().from(qaHistory);

    const unauthorized = await app.inject({
      method: 'DELETE',
      url: `/api/analysis-targets/${firstTargetId}/questions`,
      headers: stranger,
    });

    const unauthenticated = await app.inject({
      method: 'DELETE',
      url: `/api/analysis-targets/${firstTargetId}/questions`,
    });

    const nonexistent = await app.inject({
      method: 'DELETE',
      url: '/api/analysis-targets/00000000-0000-4000-8000-000000000000/questions',
      headers: owner,
    });

    const invalid = await app.inject({
      method: 'DELETE',
      url: '/api/analysis-targets/invalid-id/questions',
      headers: owner,
    });

    expect(unauthorized.statusCode).toBe(404);
    expect(unauthenticated.statusCode).toBe(401);
    expect(nonexistent.statusCode).toBe(404);
    expect(invalid.statusCode).toBe(400);

    const after = await connection.db.select().from(qaHistory);

    expect(after).toEqual(before);
  });

  it('S3-008: supports repeated clearing and allows new questions afterward', async () => {
    expect((await ask(firstTargetId)).statusCode).toBe(200);

    for (let attempt = 0; attempt < 2; attempt++) {
      const cleared = await app.inject({
        method: 'DELETE',
        url: `/api/analysis-targets/${firstTargetId}/questions`,
        headers: owner,
      });

      expect(cleared.statusCode).toBe(204);
    }

    const emptyHistory = await connection.db.select().from(qaHistory);

    expect(emptyHistory).toEqual([]);

    const newQuestion = await app.inject({
      method: 'POST',
      url: `/api/analysis-targets/${firstTargetId}/questions`,
      headers: owner,
      payload: {
        question: 'What are the main strengths?',
      },
    });

    expect(newQuestion.statusCode).toBe(200);

    const newHistory = await connection.db.select().from(qaHistory);

    expect(newHistory).toHaveLength(1);

    expect(newHistory[0]).toMatchObject({
      analysisTargetId: firstTargetId,
      question: 'What are the main strengths?',
      response: newQuestion.json(),
    });
  });
});
