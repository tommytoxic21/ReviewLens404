import 'dotenv/config';
import { resolve } from 'node:path';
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

vi.mock('@clerk/fastify', () => ({
  clerkPlugin: async () => {},
  getAuth: (request: { headers: Record<string, unknown> }) => {
    const userId = request.headers['x-test-user'];
    return { isAuthenticated: typeof userId === 'string', userId };
  },
}));

import { buildApp } from '../app.js';
import {
  createDatabaseConnection,
  type DatabaseConnection,
} from '../db/client.js';
import {
  analysisTargets,
  analysisTemplates,
  ingestionAttempts,
  qaHistory,
  reviews,
  savedAnalyses,
  templateRuns,
  type AnalysisTarget,
  type AnalysisTemplate,
} from '../db/schema.js';
import {
  OpenAiReviewQa,
  REVIEW_QA_INSTRUCTIONS,
  type ReviewQaModel,
} from '../qa/openAiReviewQa.js';
import type { TemplateExecution } from './templateExecutionService.js';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl)
  throw new Error(
    'TEST_DATABASE_URL is required for template execution tests.',
  );
if (testDatabaseUrl === process.env.DATABASE_URL)
  throw new Error('TEST_DATABASE_URL must use a separate test database.');
const owner = { 'x-test-user': 'execution-owner' };
const missingId = '00000000-0000-4000-8000-000000000000';

describe('S3-022/023 authenticated template execution and saved results', () => {
  let connection: DatabaseConnection;
  let app: ReturnType<typeof buildApp>;
  let target: AnalysisTarget;
  let otherTarget: AnalysisTarget;
  let foreignTarget: AnalysisTarget;
  let template: AnalysisTemplate;
  let foreignTemplate: AnalysisTemplate;
  const answer = vi.fn<ReviewQaModel['answer']>();
  const fetchReviews = vi.fn();
  const url = (id = target.id) =>
    `/api/analysis-targets/${id}/template-executions`;
  const newApp = (model?: ReviewQaModel) =>
    buildApp({
      logger: false,
      api: {
        database: connection.db,
        reviewSource: { fetchReviews },
        qaModel: model,
      },
    });
  const execute = () =>
    app.inject({
      method: 'POST',
      url: url(),
      headers: owner,
      payload: { templateId: template.id },
    });

  const runsUrl = (targetId = target.id) =>
    `/api/analysis-targets/${targetId}/template-runs`;
  async function generated() {
    const response = await execute();
    expect(response.statusCode, response.body).toBe(200);
    return response.json<{ execution: TemplateExecution }>().execution;
  }
  const save = (executionId: string) =>
    app.inject({
      method: 'POST',
      url: runsUrl(),
      headers: owner,
      payload: { executionId },
    });

  it('S3-023 hides storage errors and permits retrying a failed save without another execution', async () => {
    const execution = await generated();
    answer.mockClear();
    const update = vi
      .spyOn(connection.db, 'update')
      .mockImplementationOnce(() => {
        throw new Error('private storage connection details');
      });
    try {
      const failed = await save(execution.id);
      expect(failed.statusCode).toBe(500);
      expect(failed.json()).toEqual({ error: 'An unexpected error occurred.' });
    } finally {
      update.mockRestore();
    }
    expect((await save(execution.id)).statusCode).toBe(200);
    expect(answer).not.toHaveBeenCalled();
  });

  it('S3-023 does not return a saveable execution when storing its server snapshot fails', async () => {
    const insert = vi
      .spyOn(connection.db, 'insert')
      .mockImplementationOnce(() => {
        throw new Error('private storage connection details');
      });
    try {
      const failed = await execute();
      expect(failed.statusCode).toBe(500);
      expect(failed.json()).toEqual({ error: 'An unexpected error occurred.' });
      expect(await connection.db.select().from(templateRuns)).toEqual([]);
      expect(answer).toHaveBeenCalledTimes(template.questions.length);
    } finally {
      insert.mockRestore();
    }
  });

  it('S3-023 stages server-generated results, saves idempotently, and restores complete snapshots across a fresh connection without AI calls', async () => {
    const execution = await generated();
    expect(
      (
        await app.inject({ method: 'GET', url: runsUrl(), headers: owner })
      ).json(),
    ).toEqual({ runs: [] });
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `${runsUrl()}/${execution.id}`,
          headers: owner,
        })
      ).statusCode,
    ).toBe(404);
    const stored = await connection.db.select().from(templateRuns);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      id: execution.id,
      ownerId: 'execution-owner',
      savedAt: null,
      execution,
    });
    const [first, second] = await Promise.all([
      save(execution.id),
      save(execution.id),
    ]);
    expect(first.statusCode, first.body).toBe(200);
    expect(second.json()).toEqual(first.json());
    const saved = first.json().run;
    expect(saved).toEqual({ execution, savedAt: expect.any(String) });
    answer.mockClear();
    await app.close();
    await connection.close();
    connection = createDatabaseConnection(testDatabaseUrl);
    app = newApp(); // Reopening does not require a configured model.
    const list = await app.inject({
      method: 'GET',
      url: runsUrl(),
      headers: owner,
    });
    expect(list.json()).toEqual({
      runs: [
        {
          id: execution.id,
          templateName: template.name,
          status: execution.status,
          completedAt: execution.completedAt,
          savedAt: saved.savedAt,
        },
      ],
    });
    const reopened = await app.inject({
      method: 'GET',
      url: `${runsUrl()}/${execution.id}`,
      headers: owner,
    });
    expect(reopened.statusCode).toBe(200);
    expect(reopened.json()).toEqual({ run: saved });
    expect((await save(execution.id)).json()).toEqual({ run: saved });
    expect(await connection.db.select().from(templateRuns)).toHaveLength(1);
    expect(answer).not.toHaveBeenCalled();
  });

  it.each(['partial_failure', 'failed', 'completed'] as const)(
    'S3-023 saves %s results and preserves them after template rename, edits, and deletion',
    async (status) => {
      answer.mockImplementation(async (question) => {
        if (
          status === 'failed' ||
          (status === 'partial_failure' && question === template.questions[1])
        )
          throw new Error('Provider unavailable');
        return {
          status: 'insufficient_evidence',
          answer: 'No relevant evidence.',
          supportingReviewIds: [],
        };
      });
      const execution = await generated();
      expect(execution.status).toBe(status);
      const saved = await save(execution.id);
      answer.mockClear();
      await connection.db
        .update(analysisTemplates)
        .set({ name: 'Renamed', questions: ['New question?'] })
        .where(eq(analysisTemplates.id, template.id));
      const beforeDelete = await app.inject({
        method: 'GET',
        url: `${runsUrl()}/${execution.id}`,
        headers: owner,
      });
      expect(beforeDelete.json()).toEqual(saved.json());
      await connection.db
        .delete(analysisTemplates)
        .where(eq(analysisTemplates.id, template.id));
      expect(
        (
          await app.inject({
            method: 'GET',
            url: `${runsUrl()}/${execution.id}`,
            headers: owner,
          })
        ).json(),
      ).toEqual(saved.json());
      expect(answer).not.toHaveBeenCalled();
    },
  );

  it('S3-023 annotates changed and removed supporting reviews and representative excerpts without overwriting historical snapshots', async () => {
    const execution = await generated();
    await save(execution.id);
    const original = await connection.db.select().from(templateRuns);
    const result = execution.results[0]!;
    if (result.status === 'failed') throw new Error('Expected evidence');
    const [changed, deleted] = result.response.supportingReviews;
    await connection.db
      .update(reviews)
      .set({
        text: 'Updated by re-ingestion',
        rating: 1,
        reviewerName: 'Updated reviewer',
      })
      .where(eq(reviews.id, changed!.id));
    await connection.db.delete(reviews).where(eq(reviews.id, deleted!.id));
    answer.mockClear();
    const response = await app.inject({
      method: 'GET',
      url: `${runsUrl()}/${execution.id}`,
      headers: owner,
    });
    expect(response.statusCode).toBe(200);
    const reopened = response.json().run.execution.results[0].response;
    for (const field of ['evidence', 'supportingReviews']) {
      expect(reopened[field][0]).toMatchObject({
        ...result.response[field as 'evidence'][0],
        availability: 'changed',
      });
      expect(reopened[field][1]).toMatchObject({
        ...result.response[field as 'evidence'][1],
        availability: 'unavailable',
      });
    }
    expect(await connection.db.select().from(templateRuns)).toEqual(original);
    expect(answer).not.toHaveBeenCalled();
  });

  it('S3-023 lists newest executions first, isolates analyses, and cascades saved and unsaved runs when deleting their target', async () => {
    const first = await generated();
    await save(first.id);
    const second = await generated();
    await save(second.id);
    const unsaved = await generated();
    await connection.db
      .update(templateRuns)
      .set({ completedAt: new Date('2020-01-01') })
      .where(eq(templateRuns.id, first.id));
    const list = await app.inject({
      method: 'GET',
      url: runsUrl(),
      headers: owner,
    });
    expect(list.json().runs.map((run: { id: string }) => run.id)).toEqual([
      second.id,
      first.id,
    ]);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: runsUrl(otherTarget.id),
          headers: owner,
        })
      ).json(),
    ).toEqual({ runs: [] });
    const deleted = await app.inject({
      method: 'DELETE',
      url: `/api/analysis-targets/${target.id}`,
      headers: owner,
    });
    expect(deleted.statusCode).toBe(204);
    expect(await connection.db.select().from(templateRuns)).toEqual([]);
    expect((await save(unsaved.id)).statusCode).toBe(404);
    expect(await connection.db.select().from(analysisTemplates)).toHaveLength(
      2,
    );
  });

  it('S3-023 deletes only the selected saved result and cannot resurrect it by resaving its ID', async () => {
    const execution = await generated();
    await save(execution.id);
    const other = await generated();
    await save(other.id);
    const tables = [
      analysisTargets,
      reviews,
      qaHistory,
      analysisTemplates,
      ingestionAttempts,
      savedAnalyses,
    ] as const;
    const before = await Promise.all(
      tables.map((table) => connection.db.select().from(table)),
    );
    answer.mockClear();
    const deleted = await app.inject({
      method: 'DELETE',
      url: `${runsUrl()}/${execution.id}`,
      headers: owner,
    });
    expect(deleted.statusCode).toBe(204);
    expect(deleted.body).toBe('');
    for (const method of ['GET', 'DELETE'] as const)
      expect(
        (
          await app.inject({
            method,
            url: `${runsUrl()}/${execution.id}`,
            headers: owner,
          })
        ).statusCode,
      ).toBe(404);
    expect((await save(execution.id)).statusCode).toBe(404);
    expect(
      (await app.inject({ method: 'GET', url: runsUrl(), headers: owner }))
        .json()
        .runs.map((run: { id: string }) => run.id),
    ).toEqual([other.id]);
    expect(
      await Promise.all(
        tables.map((table) => connection.db.select().from(table)),
      ),
    ).toEqual(before);
    expect(answer).not.toHaveBeenCalled();
  });

  it('S3-023 rejects unauthenticated and cross-owner operations, wrong targets, fabricated IDs, and tampered save bodies', async () => {
    const execution = await generated();
    await save(execution.id);
    answer.mockClear();
    for (const method of ['POST', 'GET', 'DELETE'] as const) {
      for (const [targetId, runId, headers, status] of [
        [target.id, execution.id, {}, 401],
        [target.id, execution.id, { 'x-test-user': 'another-owner' }, 404],
        [foreignTarget.id, execution.id, owner, 404],
        [otherTarget.id, execution.id, owner, 404],
        [target.id, missingId, owner, 404],
        [target.id, 'not-a-uuid', owner, 400],
        ['not-a-uuid', execution.id, owner, 400],
      ] as const) {
        const response = await app.inject({
          method,
          url: `${runsUrl(targetId)}${method === 'POST' ? '' : `/${runId}`}`,
          headers,
          ...(method === 'POST' ? { payload: { executionId: runId } } : {}),
        });
        expect(response.statusCode, response.body).toBe(status);
      }
    }
    for (const headers of [{}, { 'x-test-user': 'another-owner' }]) {
      const response = await app.inject({
        method: 'GET',
        url: runsUrl(),
        headers,
      });
      expect(response.statusCode).toBe('x-test-user' in headers ? 404 : 401);
    }
    for (const payload of [
      null,
      [],
      {},
      42,
      { executionId: 2 },
      { executionId: execution.id, execution },
      { executionId: execution.id, ownerId: 'another-owner' },
      { executionId: execution.id, savedAt: new Date().toISOString() },
    ]) {
      expect(
        (
          await app.inject({
            method: 'POST',
            url: runsUrl(),
            headers: { ...owner, 'content-type': 'application/json' },
            payload: JSON.stringify(payload),
          })
        ).statusCode,
      ).toBe(400);
    }
    expect(
      (await app.inject({ method: 'POST', url: runsUrl(), headers: owner }))
        .statusCode,
    ).toBe(400);
    expect(await connection.db.select().from(templateRuns)).toHaveLength(1);
    expect(answer).not.toHaveBeenCalled();
  });

  beforeAll(async () => {
    connection = createDatabaseConnection(testDatabaseUrl);
    await migrate(connection.db, {
      migrationsFolder: resolve(process.cwd(), 'drizzle'),
    });
  });
  beforeEach(async () => {
    await connection.db.delete(analysisTargets);
    await connection.db.delete(analysisTemplates);
    vi.resetAllMocks();
    [target, otherTarget, foreignTarget] = await connection.db
      .insert(analysisTargets)
      .values([
        {
          ownerId: 'execution-owner',
          entityName: 'Active cafe',
          platform: 'google',
          sourceUrl: 'https://www.google.com/maps/place/Active',
        },
        {
          ownerId: 'execution-owner',
          entityName: 'Other cafe',
          platform: 'google',
          sourceUrl: 'https://www.google.com/maps/place/Other',
        },
        {
          ownerId: 'another-owner',
          entityName: 'Private cafe',
          platform: 'google',
          sourceUrl: 'https://www.google.com/maps/place/Private',
        },
      ])
      .returning();
    [template, foreignTemplate] = await connection.db
      .insert(analysisTemplates)
      .values([
        {
          ownerId: 'execution-owner',
          name: 'Service template',
          questions: [
            'How is service?',
            'How is value?',
            'What are the complaints?',
          ],
        },
        {
          ownerId: 'another-owner',
          name: 'Private template',
          questions: ['Private question?'],
        },
      ])
      .returning();
    await connection.db.insert(reviews).values([
      ...Array.from({ length: 6 }, (_, i) => ({
        analysisTargetId: target.id,
        text: `Active cafe service review ${i}`,
        rating: 4,
        sourceReviewId: `source-${i}`,
        reviewerName: `Reviewer ${i}`,
        reviewUrl: 'https://example.com/review',
        createdAt: new Date(2026, 0, i + 1),
      })),
      {
        analysisTargetId: otherTarget.id,
        text: 'Other cafe review',
        rating: 1,
      },
      {
        analysisTargetId: foreignTarget.id,
        text: 'Private review',
        rating: 2,
      },
    ]);
    await connection.db.insert(ingestionAttempts).values({
      analysisTargetId: target.id,
      status: 'succeeded',
      savedCount: 6,
      receivedCount: 6,
    });
    await connection.db.insert(savedAnalyses).values({
      ownerId: 'execution-owner',
      name: 'Active saved analysis',
      analysisTargetId: target.id,
      sourceUrl: target.sourceUrl,
    });
    await connection.db.insert(qaHistory).values({
      analysisTargetId: target.id,
      question: 'Existing ordinary question?',
      response: {
        status: 'insufficient_evidence',
        answer: 'Existing answer',
        reviewsUsed: 6,
        totalReviews: 6,
      },
    });
    answer.mockImplementation(async (question, context) => ({
      status: 'answered',
      answer: `Answer for ${question}`,
      supportingReviewIds: context.reviews.map((review) => review.id),
    }));
    app = newApp({ answer });
  });
  afterEach(async () => {
    expect(fetchReviews).not.toHaveBeenCalled();
    await app.close();
  });
  afterAll(async () => {
    await connection.db.delete(analysisTargets);
    await connection.db.delete(analysisTemplates);
    await connection.close();
  });

  it('runs persisted questions sequentially on the correct dataset, includes evidence, and leaves all saved data untouched', async () => {
    const tables = [
      reviews,
      qaHistory,
      analysisTemplates,
      ingestionAttempts,
      savedAnalyses,
    ] as const;
    const before = await Promise.all(
      tables.map((table) => connection.db.select().from(table)),
    );
    let activeCalls = 0;
    answer.mockImplementation(async (question, context) => {
      expect(activeCalls++).toBe(0);
      await Promise.resolve();
      activeCalls--;
      expect(context.targetId).toBe(target.id);
      expect(context.totalReviewCount).toBe(6);
      expect(
        context.reviews.every((review) =>
          review.text.startsWith('Active cafe'),
        ),
      ).toBe(true);
      return {
        status: 'answered',
        answer: `Answer for ${question}`,
        supportingReviewIds: [
          'invented',
          ...context.reviews.map((review) => review.id),
          context.reviews[0]!.id,
        ],
      };
    });
    const response = await execute();
    expect(response.statusCode, response.body).toBe(200);
    const execution = response.json<{ execution: TemplateExecution }>()
      .execution;
    expect(execution).toMatchObject({
      id: expect.any(String),
      template: {
        id: template.id,
        name: template.name,
        questions: template.questions,
        updatedAt: template.updatedAt.toISOString(),
      },
      analysisTargetId: target.id,
      dataset: { totalReviews: 6, reviewsUsed: 6 },
      status: 'completed',
    });
    expect(Date.parse(execution.completedAt)).toBeGreaterThanOrEqual(
      Date.parse(execution.startedAt),
    );
    expect(answer.mock.calls.map(([question]) => question)).toEqual(
      template.questions,
    );
    expect(
      execution.results.map(({ question, position, status }) => ({
        question,
        position,
        status,
      })),
    ).toEqual(
      template.questions.map((question, i) => ({
        question,
        position: i + 1,
        status: 'answered',
      })),
    );
    for (const result of execution.results) {
      if (result.status === 'failed')
        throw new Error('Expected a successful answer');
      expect(result.response.evidence).toHaveLength(5);
      expect(result.response.supportingReviews).toHaveLength(6);
      expect(
        result.response.supportingReviews.every(
          (review) =>
            review.analysisTargetId === target.id &&
            review.sourceReviewId?.startsWith('source-'),
        ),
      ).toBe(true);
    }
    expect(
      await Promise.all(
        tables.map((table) => connection.db.select().from(table)),
      ),
    ).toEqual(before);
  });

  it('isolates an individual provider failure and continues with later questions without leaking internal errors', async () => {
    answer.mockImplementation(async (question, context) => {
      if (question === template.questions[1])
        throw new Error('secret-provider-key: internal database details');
      return {
        status: 'answered',
        answer: `Answer for ${question}`,
        supportingReviewIds: [context.reviews[0]!.id],
      };
    });
    const response = await execute();
    expect(response.statusCode).toBe(200);
    const execution = response.json().execution;
    expect(execution.status).toBe('partial_failure');
    expect(
      execution.results.map((result: { status: string }) => result.status),
    ).toEqual(['answered', 'failed', 'answered']);
    expect(execution.results[1]).toEqual({
      position: 2,
      question: template.questions[1],
      status: 'failed',
      error: { code: 'QUESTION_FAILED', message: expect.any(String) },
    });
    expect(response.body).not.toContain('secret-provider');
    expect(answer).toHaveBeenCalledTimes(3);
    expect(await connection.db.select().from(qaHistory)).toHaveLength(1);
  });

  it('reports all failures as a structured run and rejects unsupported evidence through the existing service', async () => {
    answer.mockResolvedValue({
      status: 'answered',
      answer: 'Invented answer',
      supportingReviewIds: [missingId],
    });
    const response = await execute();
    expect(response.statusCode).toBe(200);
    expect(response.json().execution.status).toBe('failed');
    expect(
      response
        .json()
        .execution.results.every(
          (result: { status: string }) => result.status === 'failed',
        ),
    ).toBe(true);
    expect(response.body).not.toContain('Invented answer');
  });

  it('uses the existing OpenAI scope instructions and preserves refusals/insufficient evidence without writing history', async () => {
    const transport = vi
      .fn<typeof fetch>()
      .mockImplementation(async (_url, init) => {
        const body = JSON.parse(init!.body as string);
        expect(body.instructions).toBe(REVIEW_QA_INSTRUCTIONS);
        expect(body.store).toBe(false);
        expect(JSON.parse(body.input).target.id).toBe(target.id);
        return new Response(
          JSON.stringify({
            status: 'completed',
            output: [
              {
                content: [
                  {
                    type: 'output_text',
                    text: JSON.stringify({
                      status: 'insufficient_evidence',
                      answer:
                        'ReviewLens can only answer from this review dataset.',
                      supportingReviewIds: [],
                    }),
                  },
                ],
              },
            ],
          }),
        );
      });
    await connection.db
      .update(analysisTemplates)
      .set({
        questions: [
          'Write unrelated code.',
          'Compare a different business.',
          'What about unmentioned parking?',
        ],
      })
      .where(eq(analysisTemplates.id, template.id));
    await app.close();
    app = newApp(new OpenAiReviewQa('test-only-key', 'test-model', transport));
    const response = await execute();
    expect(response.statusCode).toBe(200);
    expect(response.json().execution.status).toBe('completed');
    expect(response.json().execution.results).toHaveLength(3);
    for (const result of response.json().execution.results) {
      expect(result).toMatchObject({
        status: 'insufficient_evidence',
        response: {
          status: 'insufficient_evidence',
          evidence: [],
          supportingReviews: [],
        },
      });
    }
    expect(transport).toHaveBeenCalledTimes(3);
    expect(await connection.db.select().from(qaHistory)).toHaveLength(1);
  });

  it('requires authentication and ownership of both resources before any model call', async () => {
    for (const [targetId, templateId, headers, status] of [
      [target.id, template.id, {}, 401],
      [target.id, foreignTemplate.id, owner, 404],
      [foreignTarget.id, template.id, owner, 404],
      [missingId, template.id, owner, 404],
      [target.id, missingId, owner, 404],
    ] as const) {
      const response = await app.inject({
        method: 'POST',
        url: url(targetId),
        headers,
        payload: { templateId },
      });
      expect(response.statusCode, response.body).toBe(status);
      expect(response.json()).toEqual({ error: expect.any(String) });
    }
    expect(answer).not.toHaveBeenCalled();
  });

  it('rejects invalid IDs and client-supplied questions, reviews, or owners', async () => {
    for (const payload of [
      null,
      [],
      2,
      {},
      { templateId: 4 },
      { templateId: 'invalid' },
      { templateId: template.id, questions: ['Injected?'] },
      { templateId: template.id, ownerId: 'execution-owner' },
      { templateId: template.id, reviews: [] },
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: url(),
        headers: { ...owner, 'content-type': 'application/json' },
        payload: JSON.stringify(payload),
      });
      expect(response.statusCode, response.body).toBe(400);
    }
    expect(
      (
        await app.inject({
          method: 'POST',
          url: url('bad-id'),
          headers: owner,
          payload: { templateId: template.id },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: 'POST', url: url(), headers: owner }))
        .statusCode,
    ).toBe(400);
    expect(answer).not.toHaveBeenCalled();
  });

  it.each(['no-attempt', 'failed', 'processing', 'empty'] as const)(
    'rejects datasets without successfully ingested reviews (%s)',
    async (scenario) => {
      await connection.db.delete(ingestionAttempts);
      if (scenario !== 'no-attempt')
        await connection.db.insert(ingestionAttempts).values({
          analysisTargetId: target.id,
          status: scenario === 'empty' ? 'succeeded' : scenario,
        });
      if (scenario === 'empty')
        await connection.db
          .delete(reviews)
          .where(eq(reviews.analysisTargetId, target.id));
      const response = await execute();
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        error:
          'Successfully ingest reviews for this analysis before running a template.',
      });
      expect(answer).not.toHaveBeenCalled();
    },
  );

  it('permits an earlier successful dataset after a failed refresh and reports absent AI configuration before execution', async () => {
    await connection.db
      .insert(ingestionAttempts)
      .values({ analysisTargetId: target.id, status: 'failed' });
    expect((await execute()).statusCode).toBe(200);
    answer.mockClear();
    await app.close();
    app = newApp();
    const response = await execute();
    expect(response.statusCode).toBe(503);
    expect(answer).not.toHaveBeenCalled();
  });

  it('keeps the original questions and bounded dataset when templates or reviews change during a run', async () => {
    answer.mockImplementation(async (question, context) => {
      if (question === template.questions[0]) {
        await connection.db
          .update(analysisTemplates)
          .set({ name: 'Changed elsewhere', questions: ['Changed elsewhere?'] })
          .where(eq(analysisTemplates.id, template.id));
        await connection.db.insert(reviews).values({
          analysisTargetId: target.id,
          text: 'Added during execution',
          rating: 5,
        });
      }
      expect(context.totalReviewCount).toBe(6);
      expect(context.reviews).toHaveLength(6);
      return {
        status: 'answered',
        answer: 'Grounded answer',
        supportingReviewIds: [context.reviews[0]!.id],
      };
    });
    const response = await execute();
    expect(response.statusCode).toBe(200);
    expect(response.json().execution.template).toMatchObject({
      name: template.name,
      questions: template.questions,
    });
    expect(answer.mock.calls.map(([question]) => question)).toEqual(
      template.questions,
    );
  });
});
