import 'dotenv/config';
import { resolve } from 'node:path';
import { eq, sql } from 'drizzle-orm';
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
import { analysisTargets, analysisTemplates } from '../db/schema.js';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl)
  throw new Error('TEST_DATABASE_URL is required to run template API tests.');
if (testDatabaseUrl === process.env.DATABASE_URL)
  throw new Error('TEST_DATABASE_URL must use a separate test database.');

const baseUrl = '/api/analysis-templates';
const owner = { 'x-test-user': 'template-owner' };
const stranger = { 'x-test-user': 'template-stranger' };
const missingId = '00000000-0000-4000-8000-000000000000';
const validInput = {
  name: 'Service insights',
  questions: ['What works well?', 'What should improve?'],
};

describe('S3-021 analysis template API and persistence', () => {
  let connection: DatabaseConnection;
  let app: ReturnType<typeof buildApp>;
  const answer = vi.fn();
  const fetchReviews = vi.fn();

  function newApp() {
    return buildApp({
      logger: false,
      api: {
        database: connection.db,
        reviewSource: { fetchReviews },
        qaModel: { answer },
      },
    });
  }

  beforeAll(async () => {
    connection = createDatabaseConnection(testDatabaseUrl);
    await migrate(connection.db, {
      migrationsFolder: resolve(process.cwd(), 'drizzle'),
    });
  });
  beforeEach(async () => {
    await connection.db.delete(analysisTemplates);
    vi.clearAllMocks();
    app = newApp();
  });
  afterEach(async () => {
    expect(answer).not.toHaveBeenCalled();
    expect(fetchReviews).not.toHaveBeenCalled();
    await app.close();
  });
  afterAll(async () => {
    await connection.db.delete(analysisTemplates);
    await connection.close();
  });

  async function createTemplate() {
    const response = await app.inject({
      method: 'POST',
      url: baseUrl,
      headers: owner,
      payload: validInput,
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json<{
      template: {
        id: string;
        name: string;
        questions: string[];
        createdAt: string;
        updatedAt: string;
      };
    }>().template;
  }

  it('creates, lists, and retrieves ordered questions after restarting the app and database connection', async () => {
    const response = await app.inject({
      method: 'POST',
      url: baseUrl,
      headers: owner,
      payload: {
        name: '  Service insights\n',
        questions: ['  Second topic?  ', '\tFirst topic?\n'],
      },
    });
    expect(response.statusCode).toBe(201);
    const template = response.json().template;
    expect(template).toEqual({
      id: expect.any(String),
      name: 'Service insights',
      questions: ['Second topic?', 'First topic?'],
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    });
    expect(Number.isNaN(Date.parse(template.createdAt))).toBe(false);
    const [persisted] = await connection.db.select().from(analysisTemplates);
    expect(persisted).toMatchObject({
      id: template.id,
      ownerId: 'template-owner',
      questions: template.questions,
    });
    await app.close();
    await connection.close();
    connection = createDatabaseConnection(testDatabaseUrl);
    app = newApp();
    const get = await app.inject({
      method: 'GET',
      url: `${baseUrl}/${template.id}`,
      headers: owner,
    });
    expect(get.statusCode).toBe(200);
    expect(get.json()).toEqual({ template });
    const list = await app.inject({
      method: 'GET',
      url: baseUrl,
      headers: owner,
    });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toEqual({ templates: [template] });
  });

  it('renames, adds, edits, reorders, and removes questions without changing identity or creation time', async () => {
    const original = await createTemplate();
    const oldDate = new Date('2020-01-01T00:00:00Z');
    await connection.db
      .update(analysisTemplates)
      .set({ updatedAt: oldDate })
      .where(eq(analysisTemplates.id, original.id));
    const renamed = await app.inject({
      method: 'PATCH',
      url: `${baseUrl}/${original.id}`,
      headers: owner,
      payload: { name: '  Renamed template  ' },
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().template).toMatchObject({
      ...original,
      name: 'Renamed template',
      updatedAt: expect.any(String),
    });
    expect(Date.parse(renamed.json().template.updatedAt)).toBeGreaterThan(
      oldDate.getTime(),
    );

    for (const questions of [
      [...validInput.questions, 'Any recurring complaints?'],
      [
        'Any recurring complaints?',
        'What stands out?',
        validInput.questions[0],
      ],
      ['What stands out?'],
    ]) {
      const updated = await app.inject({
        method: 'PATCH',
        url: `${baseUrl}/${original.id}`,
        headers: owner,
        payload: { questions },
      });
      expect(updated.statusCode).toBe(200);
      expect(updated.json().template).toMatchObject({
        id: original.id,
        name: 'Renamed template',
        questions,
        createdAt: original.createdAt,
      });
      const get = await app.inject({
        method: 'GET',
        url: `${baseUrl}/${original.id}`,
        headers: owner,
      });
      expect(get.json()).toEqual(updated.json());
    }
    const both = await app.inject({
      method: 'PATCH',
      url: `${baseUrl}/${original.id}`,
      headers: owner,
      payload: { name: 'Final name', questions: ['  Final question?  '] },
    });
    expect(both.statusCode).toBe(200);
    expect(both.json().template).toMatchObject({
      name: 'Final name',
      questions: ['Final question?'],
    });
  });

  it('accepts one or five questions and boundary lengths, including duplicate names and questions', async () => {
    for (const questions of [
      ['q'.repeat(500)],
      Array(5).fill('q'.repeat(500)),
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: baseUrl,
        headers: owner,
        payload: { name: 'n'.repeat(200), questions },
      });
      expect(response.statusCode, response.body).toBe(201);
      expect(response.json().template.questions).toEqual(questions);
    }
  });

  it('lists only owned templates newest first with stable ID ordering for ties', async () => {
    const rows = [
      {
        id: '00000000-0000-4000-8000-000000000001',
        ownerId: 'template-owner',
        name: 'Old',
        createdAt: new Date('2020-01-01'),
      },
      {
        id: '00000000-0000-4000-8000-000000000003',
        ownerId: 'template-owner',
        name: 'New B',
        createdAt: new Date('2020-01-02'),
      },
      {
        id: '00000000-0000-4000-8000-000000000002',
        ownerId: 'template-owner',
        name: 'New A',
        createdAt: new Date('2020-01-02'),
      },
      {
        id: '00000000-0000-4000-8000-000000000004',
        ownerId: 'template-stranger',
        name: 'Private',
        createdAt: new Date('2020-01-03'),
      },
    ];
    await connection.db
      .insert(analysisTemplates)
      .values(rows.map((row) => ({ ...row, questions: ['Question?'] })));
    const list = await app.inject({
      method: 'GET',
      url: baseUrl,
      headers: owner,
    });
    expect(
      list.json().templates.map((template: { name: string }) => template.name),
    ).toEqual(['New A', 'New B', 'Old']);
    const otherList = await app.inject({
      method: 'GET',
      url: baseUrl,
      headers: stranger,
    });
    expect(
      otherList
        .json()
        .templates.map((template: { name: string }) => template.name),
    ).toEqual(['Private']);
  });

  it('deletes an owned template persistently and returns 404 on repeated deletion', async () => {
    const template = await createTemplate();
    const response = await app.inject({
      method: 'DELETE',
      url: `${baseUrl}/${template.id}`,
      headers: owner,
    });
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
    expect(await connection.db.select().from(analysisTemplates)).toEqual([]);
    const list = await app.inject({
      method: 'GET',
      url: baseUrl,
      headers: owner,
    });
    expect(list.json()).toEqual({ templates: [] });
    for (const method of ['GET', 'DELETE'] as const) {
      const missing = await app.inject({
        method,
        url: `${baseUrl}/${template.id}`,
        headers: owner,
      });
      expect(missing.statusCode).toBe(404);
      expect(missing.json()).toEqual({
        error: 'Analysis template was not found.',
      });
    }
  });

  it('rejects cross-user reads, updates, and deletes identically to missing templates', async () => {
    const template = await createTemplate();
    for (const method of ['GET', 'PATCH', 'DELETE'] as const) {
      for (const [id, headers] of [
        [template.id, stranger],
        [missingId, owner],
      ] as const) {
        const response = await app.inject({
          method,
          url: `${baseUrl}/${id}`,
          headers,
          ...(method === 'PATCH'
            ? { payload: { name: 'Stolen', questions: ['Changed?'] } }
            : {}),
        });
        expect(response.statusCode).toBe(404);
        expect(response.json()).toEqual({
          error: 'Analysis template was not found.',
        });
      }
    }
    const otherList = await app.inject({
      method: 'GET',
      url: baseUrl,
      headers: stranger,
    });
    expect(otherList.json()).toEqual({ templates: [] });
    const get = await app.inject({
      method: 'GET',
      url: `${baseUrl}/${template.id}`,
      headers: owner,
    });
    expect(get.json()).toEqual({ template });
  });

  it('requires authentication on all five endpoints before accessing data', async () => {
    const template = await createTemplate();
    for (const [method, suffix] of [
      ['POST', ''],
      ['GET', ''],
      ['GET', `/${template.id}`],
      ['PATCH', `/${template.id}`],
      ['DELETE', `/${template.id}`],
    ] as const) {
      const response = await app.inject({
        method,
        url: `${baseUrl}${suffix}`,
        ...(method === 'POST' || method === 'PATCH'
          ? { payload: validInput }
          : {}),
      });
      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual({ error: 'Authentication required.' });
    }
    expect(await connection.db.select().from(analysisTemplates)).toHaveLength(
      1,
    );
  });

  it.each(['GET', 'PATCH', 'DELETE'] as const)(
    'rejects malformed template IDs on %s',
    async (method) => {
      const response = await app.inject({
        method,
        url: `${baseUrl}/not-a-uuid`,
        headers: owner,
        ...(method === 'PATCH' ? { payload: { name: 'Valid name' } } : {}),
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        error: 'Analysis template ID is invalid.',
      });
    },
  );

  const invalidInputs = [
    null,
    [],
    'text',
    1,
    {},
    { ...validInput, name: null },
    { ...validInput, name: 1 },
    { ...validInput, name: '' },
    { ...validInput, name: ' \t\n\u00a0 ' },
    { ...validInput, name: 'a'.repeat(201) },
    { ...validInput, name: 'bad\0name' },
    { ...validInput, questions: null },
    { ...validInput, questions: 'question' },
    { ...validInput, questions: [] },
    { ...validInput, questions: Array(6).fill('Question?') },
    ...[
      null,
      1,
      {},
      [],
      '',
      ' \n\t\u00a0',
      'q'.repeat(501),
      'bad\0question',
    ].map((question) => ({ ...validInput, questions: ['Valid?', question] })),
    { ...validInput, ownerId: 'template-stranger' },
    { ...validInput, userId: 'template-stranger' },
    { ...validInput, analysisTargetId: missingId },
    { ...validInput, id: missingId },
  ];
  it.each(invalidInputs.map((payload, index) => ({ payload, index })))(
    'rejects invalid input $index on create and update without mutation',
    async ({ payload }) => {
      const template = await createTemplate();
      for (const method of ['POST', 'PATCH'] as const) {
        const response = await app.inject({
          method,
          url: method === 'POST' ? baseUrl : `${baseUrl}/${template.id}`,
          headers: { ...owner, 'content-type': 'application/json' },
          payload: JSON.stringify(payload),
        });
        expect(response.statusCode, response.body).toBe(400);
        expect(response.json()).toEqual({ error: expect.any(String) });
      }
      const get = await app.inject({
        method: 'GET',
        url: `${baseUrl}/${template.id}`,
        headers: owner,
      });
      expect(get.json()).toEqual({ template });
      expect(await connection.db.select().from(analysisTemplates)).toHaveLength(
        1,
      );
    },
  );

  it('requires both fields on create and a body on create and patch', async () => {
    for (const payload of [
      { name: 'Missing questions' },
      { questions: ['Missing name?'] },
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: baseUrl,
        headers: owner,
        payload,
      });
      expect(response.statusCode).toBe(400);
    }
    for (const method of ['POST', 'PATCH'] as const) {
      const response = await app.inject({
        method,
        url: method === 'POST' ? baseUrl : `${baseUrl}/${missingId}`,
        headers: owner,
      });
      expect(response.statusCode).toBe(400);
    }
  });

  it('does not depend on targets and survives deletion of the owners targets', async () => {
    const template = await createTemplate();
    const targets = await connection.db
      .insert(analysisTargets)
      .values(
        ['First', 'Second'].map((entityName) => ({
          ownerId: 'template-owner',
          entityName,
          platform: 'google',
          sourceUrl: 'https://www.google.com/maps/place/Cafe',
        })),
      )
      .returning();
    for (const target of targets) {
      const deleted = await app.inject({
        method: 'DELETE',
        url: `/api/analysis-targets/${target.id}`,
        headers: owner,
      });
      expect(deleted.statusCode).toBe(204);
    }
    const get = await app.inject({
      method: 'GET',
      url: `${baseUrl}/${template.id}`,
      headers: owner,
    });
    expect(get.json()).toEqual({ template });
  });

  it('enforces database constraints even when writes bypass API validation', async () => {
    const invalidValues = [
      { name: '', questions: ['Valid?'] },
      { name: '\t\n ', questions: ['Valid?'] },
      { name: 'n'.repeat(201), questions: ['Valid?'] },
      { name: 'Valid', questions: [] },
      { name: 'Valid', questions: Array(6).fill('Valid?') },
      ...[0, 1, 2, 3, 4].flatMap((position) =>
        ['', '\t\n ', 'q'.repeat(501), null].map((value) => ({
          name: 'Valid',
          questions: Array.from({ length: 5 }, (_, index) =>
            index === position ? value : 'Valid?',
          ),
        })),
      ),
    ];
    for (const values of invalidValues) {
      await expect(
        connection.db.insert(analysisTemplates).values({
          ...values,
          ownerId: 'template-owner',
          questions: values.questions as string[],
        }),
      ).rejects.toMatchObject({ cause: { code: '23514' } });
    }
    await expect(
      connection.db.execute(
        sql`INSERT INTO analysis_templates (owner_id, name, questions) VALUES ('template-owner', 'Valid', ARRAY[['One?', 'Two?']])`,
      ),
    ).rejects.toMatchObject({ cause: { code: '23514' } });
    await expect(
      connection.db.execute(
        sql`INSERT INTO analysis_templates (owner_id, name, questions) VALUES ('template-owner', 'Valid', '[0:0]={"Question?"}'::text[])`,
      ),
    ).rejects.toMatchObject({ cause: { code: '23514' } });
    await expect(
      connection.db.execute(
        sql`INSERT INTO analysis_templates (owner_id, name, questions) VALUES ('template-owner', 'Valid', NULL)`,
      ),
    ).rejects.toMatchObject({ cause: { code: '23502' } });
    expect(await connection.db.select().from(analysisTemplates)).toEqual([]);
  });
});
