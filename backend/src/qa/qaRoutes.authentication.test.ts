import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import type { Database } from '../db/client.js';
import { registerReviewQaRoutes } from './qaRoutes.js';

const targetId = '11111111-1111-4111-8111-111111111111';

describe('Q&A route authentication guards', () => {
  it.each(['GET', 'DELETE'] as const)(
    'rejects an unauthenticated %s request directly in the route handler',
    async (method) => {
      const select = vi.fn();
      const remove = vi.fn();

      const database = {
        select,
        delete: remove,
      } as unknown as Database;

      const app = Fastify({ logger: false });

      app.decorateRequest('authenticationContext', null);

      registerReviewQaRoutes(app, { database });

      try {
        await app.ready();

        const response = await app.inject({
          method,
          url: `/analysis-targets/${targetId}/questions`,
        });

        expect(response.statusCode).toBe(401);

        expect(response.json()).toMatchObject({
          message: 'Authentication required.',
        });

        expect(select).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
      } finally {
        await app.close();
      }
    },
  );
});
