import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import type { Database } from '../db/client.js';

const clerk = {
  publishableKey: 'pk_test_Y2xlcmsuZXhhbXBsZS5jb20k',
  secretKey: 'sk_test_not-a-real-secret',
  telemetry: { disabled: true },
};
const templatePath =
  '/api/analysis-templates/11111111-1111-4111-8111-111111111111';

describe('analysis template routes with real Clerk authentication middleware', () => {
  it.each([
    ['POST', '/api/analysis-templates'],
    ['GET', '/api/analysis-templates'],
    ['GET', templatePath],
    ['PATCH', templatePath],
    ['DELETE', templatePath],
    [
      'POST',
      '/api/analysis-targets/11111111-1111-4111-8111-111111111111/template-runs',
    ],
    [
      'GET',
      '/api/analysis-targets/11111111-1111-4111-8111-111111111111/template-runs',
    ],
    [
      'GET',
      '/api/analysis-targets/11111111-1111-4111-8111-111111111111/template-runs/11111111-1111-4111-8111-111111111111',
    ],
    [
      'DELETE',
      '/api/analysis-targets/11111111-1111-4111-8111-111111111111/template-runs/11111111-1111-4111-8111-111111111111',
    ],
    [
      'POST',
      '/api/analysis-targets/11111111-1111-4111-8111-111111111111/template-executions',
    ],
  ] as const)(
    'rejects missing and invalid sessions on %s %s before database access',
    async (method, url) => {
      const operations = {
        select: vi.fn(),
        insert: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
      };
      const app = buildApp({
        clerk,
        logger: false,
        api: {
          database: operations as unknown as Database,
          reviewSource: { fetchReviews: vi.fn() },
        },
      });
      try {
        for (const headers of [
          {},
          { authorization: 'Bearer invalid-session-token' },
        ]) {
          const response = await app.inject({
            method,
            url,
            headers,
            ...(method === 'POST' || method === 'PATCH'
              ? { payload: { name: 'Template', questions: ['Question?'] } }
              : {}),
          });
          expect(response.statusCode).toBe(401);
          expect(response.json()).toEqual({
            error: 'Authentication required.',
          });
        }
        for (const operation of Object.values(operations)) {
          expect(operation).not.toHaveBeenCalled();
        }
      } finally {
        await app.close();
      }
    },
  );
});
