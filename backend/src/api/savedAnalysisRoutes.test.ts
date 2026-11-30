import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../db/client.js';

const mocks = vi.hoisted(() => ({
  createSavedAnalysis: vi.fn(),
  listSavedAnalysesForOwner: vi.fn(),
  renameSavedAnalysisForOwner: vi.fn(),
  requireSavedAnalysisForOwner: vi.fn(),
  saveAsSavedAnalysisForOwner: vi.fn(),
}));

vi.mock('../authentication.js', () => ({
  requireAuthentication: async (request: {
    authenticationContext: { userId: string } | null;
  }) => {
    request.authenticationContext = { userId: 'authenticated-owner' };
  },
}));

vi.mock('../analysisTargets/analysisTargetRepository.js', () => ({
  createAnalysisTarget: vi.fn(),
  deleteAnalysisTargetForOwner: vi.fn(),
  listAnalysisTargetsForOwner: vi.fn(),
  requireAnalysisTargetForOwner: vi.fn(),
}));

vi.mock('../analyses/savedAnalysisRepository.js', () => ({
  createSavedAnalysis: mocks.createSavedAnalysis,
  listSavedAnalysesForOwner: mocks.listSavedAnalysesForOwner,
  renameSavedAnalysisForOwner: mocks.renameSavedAnalysisForOwner,
  requireSavedAnalysisForOwner: mocks.requireSavedAnalysisForOwner,
  saveAsSavedAnalysisForOwner: mocks.saveAsSavedAnalysisForOwner,
}));

vi.mock('../ingestion/ingestionRepository.js', () => ({
  getLatestIngestionAttemptForOwnedTarget: vi.fn(),
}));

vi.mock('../ingestion/ingestionService.js', () => ({
  ingestReviewsForOwnedTarget: vi.fn(),
}));

vi.mock('../reviews/reviewRepository.js', () => ({
  listReviewsForOwnedTarget: vi.fn(),
}));

vi.mock('../qa/qaRoutes.js', () => ({
  registerReviewQaRoutes: vi.fn(),
}));

import { registerApiRoutes } from './routes.js';

const savedAnalysis = {
  id: '98f8879e-e3ce-4996-a30a-54b3bc4c8b3f',
  name: 'Cafe feedback',
  ownerId: 'authenticated-owner',
  sourceUrl: 'https://www.google.com/maps/place/Detected+Cafe',
  analysisTargetId: '95e45525-b82f-4f07-906c-864b4611b4e8',
  createdAt: new Date('2026-01-02T00:00:00.000Z'),
};
const serializedAnalysis = {
  ...savedAnalysis,
  createdAt: savedAnalysis.createdAt.toISOString(),
};

describe('saved analysis routes', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    mocks.createSavedAnalysis.mockResolvedValue(savedAnalysis);
    mocks.listSavedAnalysesForOwner.mockResolvedValue([savedAnalysis]);
    mocks.renameSavedAnalysisForOwner.mockImplementation(
      async (_db, _context, _id, input) => ({
        ...savedAnalysis,
        name: input.name.trim(),
      }),
    );
    mocks.requireSavedAnalysisForOwner.mockResolvedValue(savedAnalysis);
    mocks.saveAsSavedAnalysisForOwner.mockResolvedValue({
      ...savedAnalysis,
      id: 'copy-analysis-id',
      name: 'Cafe feedback copy',
      analysisTargetId: 'copy-target-id',
    });

    app = Fastify();
    app.decorateRequest('authenticationContext', null);
    await app.register(
      async (api) =>
        registerApiRoutes(api, {
          database: {} as unknown as Database,
          reviewSource: { fetchReviews: vi.fn().mockResolvedValue([]) },
        }),
      { prefix: '/api' },
    );
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  it('creates an analysis with the authenticated owner and returns its record', async () => {
    const invalidName = await app.inject({
      method: 'POST',
      url: '/api/analyses',
      payload: {
        name: 12,
        analysisTargetId: savedAnalysis.analysisTargetId,
      },
    });
    expect(invalidName.statusCode).toBe(400);

    const response = await app.inject({
      method: 'POST',
      url: '/api/analyses',
      payload: {
        name: 'Cafe feedback',
        analysisTargetId: savedAnalysis.analysisTargetId,
        ownerId: 'untrusted-owner',
      },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ analysis: serializedAnalysis });
    expect(mocks.createSavedAnalysis).toHaveBeenCalledWith(
      expect.anything(),
      { userId: 'authenticated-owner' },
      {
        name: 'Cafe feedback',
        analysisTargetId: savedAnalysis.analysisTargetId,
      },
    );
  });

  it('rejects a missing target ID and lists and retrieves saved analyses', async () => {
    const missingTarget = await app.inject({
      method: 'POST',
      url: '/api/analyses',
      payload: { name: 'Cafe feedback' },
    });
    expect(missingTarget.statusCode).toBe(400);

    const listResponse = await app.inject({
      method: 'GET',
      url: '/api/analyses',
    });
    expect(listResponse.json()).toEqual({ analyses: [serializedAnalysis] });
    expect(mocks.listSavedAnalysesForOwner).toHaveBeenCalledWith(
      expect.anything(),
      { userId: 'authenticated-owner' },
    );

    const getResponse = await app.inject({
      method: 'GET',
      url: `/api/analyses/${savedAnalysis.id}`,
    });
    expect(getResponse.json()).toEqual({ analysis: serializedAnalysis });
    expect(mocks.requireSavedAnalysisForOwner).toHaveBeenCalledWith(
      expect.anything(),
      { userId: 'authenticated-owner' },
      savedAnalysis.id,
    );
  });

  it('renames the analysis using only a name and the authenticated owner', async () => {
    const response = await app.inject({
      method: 'PATCH',
      url: `/api/analyses/${savedAnalysis.id}`,
      payload: { name: 'Updated cafe', ownerId: 'untrusted-owner' },
    });

    expect(response.statusCode).toBe(400);

    const validResponse = await app.inject({
      method: 'PATCH',
      url: `/api/analyses/${savedAnalysis.id}`,
      payload: { name: 'Updated cafe' },
    });

    expect(validResponse.statusCode).toBe(200);
    expect(validResponse.json()).toEqual({
      analysis: {
        ...serializedAnalysis,
        name: 'Updated cafe',
      },
    });
    expect(mocks.renameSavedAnalysisForOwner).toHaveBeenCalledWith(
      expect.anything(),
      { userId: 'authenticated-owner' },
      savedAnalysis.id,
      { name: 'Updated cafe' },
    );
  });

  it('rejects missing and non-string rename names', async () => {
    for (const payload of [{}, { name: 12 }, { sourceUrl: 'https://other' }]) {
      const response = await app.inject({
        method: 'PATCH',
        url: `/api/analyses/${savedAnalysis.id}`,
        payload,
      });
      expect(response.statusCode).toBe(400);
    }

    expect(mocks.renameSavedAnalysisForOwner).not.toHaveBeenCalled();
  });

  it('creates a Save As copy using the authenticated owner and only the new name', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `/api/analyses/${savedAnalysis.id}/save-as`,
      payload: { name: 'Cafe feedback copy', ownerId: 'untrusted-owner' },
    });

    expect(response.statusCode).toBe(400);

    const validResponse = await app.inject({
      method: 'POST',
      url: `/api/analyses/${savedAnalysis.id}/save-as`,
      payload: { name: 'Cafe feedback copy' },
    });

    expect(validResponse.statusCode).toBe(201);
    expect(validResponse.json()).toMatchObject({
      analysis: {
        id: 'copy-analysis-id',
        name: 'Cafe feedback copy',
        analysisTargetId: 'copy-target-id',
      },
    });
    expect(mocks.saveAsSavedAnalysisForOwner).toHaveBeenCalledWith(
      expect.anything(),
      { userId: 'authenticated-owner' },
      savedAnalysis.id,
      { name: 'Cafe feedback copy' },
    );
  });
});
