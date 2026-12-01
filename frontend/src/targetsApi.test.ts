import { afterEach, describe, expect, it, vi } from 'vitest';
import { targetsApi, type ReviewFilters } from './targetsApi';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('targetsApi', () => {
  it.each<[ReviewFilters, string]>([
    [{ minRating: 4 }, '?minRating=4'],
    [{ maxRating: 2 }, '?maxRating=2'],
    [{ startDate: '2026-01-01' }, '?startDate=2026-01-01'],
    [{ endDate: '2026-01-31' }, '?endDate=2026-01-31'],
    [
      {
        minRating: 3.5,
        maxRating: 5,
        startDate: '2026-01-01',
        endDate: '2026-01-31',
      },
      '?minRating=3.5&maxRating=5&startDate=2026-01-01&endDate=2026-01-31',
    ],
    [{}, ''],
  ])('sends only the applied filter parameters %j', async (filters, suffix) => {
    const dataset = { reviews: [], reviewCount: 0 };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(dataset));
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    await expect(
      targetsApi.listReviews('token', 'target/1', controller.signal, filters),
    ).resolves.toEqual(dataset);
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/analysis-targets/target%2F1/reviews${suffix}`,
      expect.objectContaining({
        signal: controller.signal,
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token',
        },
      }),
    );
  });
  it('loads the complete dataset with authentication, cancellation, and no cached response', async () => {
    const dataset = {
      reviews: [
        {
          id: 'persisted-id',
          rating: 4,
          reviewText: 'Full review',
          reviewedAt: null,
          reviewerName: null,
          reviewUrl: null,
        },
      ],
      reviewCount: 1,
    };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(dataset));
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    await expect(
      targetsApi.listReviews('session-token', 'target/1', controller.signal),
    ).resolves.toEqual(dataset);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/analysis-targets/target%2F1/reviews',
      {
        signal: controller.signal,
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer session-token',
        },
      },
    );
  });

  it('propagates complete-dataset access failures to the browser', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse({ error: 'Analysis target was not found.' }, 404),
        ),
    );
    await expect(targetsApi.listReviews('token', 'missing')).rejects.toThrow(
      'Analysis target was not found.',
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the Clerk token and maps owner-scoped target responses', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        targets: [
          {
            id: 'target-1',
            entityName: 'ReviewLens Coffee',
            platform: 'google',
            sourceUrl: 'https://www.google.com/maps/place/ReviewLens+Coffee',
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(targetsApi.list('verified-session-token')).resolves.toEqual([
      {
        id: 'target-1',
        name: 'ReviewLens Coffee',
        platform: 'google',
        sourceReference: 'https://www.google.com/maps/place/ReviewLens+Coffee',
        ingestionStatus: undefined,
        ingestionError: undefined,
        rejectedCount: undefined,
      },
    ]);
    expect(fetchMock).toHaveBeenCalledWith('/api/analysis-targets', {
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer verified-session-token',
      },
    });
  });

  it('maps the latest ingestion rejected count for a target', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          target: {
            id: 'target-1',
            entityName: 'Detected Coffee',
            platform: 'google',
            sourceUrl: 'https://www.google.com/maps/place/ReviewLens+Coffee',
          },
          latestIngestion: {
            status: 'succeeded',
            errorMessage: null,
            rejectedCount: 3,
          },
          reviews: [],
        }),
      ),
    );

    await expect(
      targetsApi.get('verified-session-token', 'target-1'),
    ).resolves.toMatchObject({
      id: 'target-1',
      rejectedCount: 3,
    });
  });

  it('loads the saved analysis identity with its persisted preview and summary', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        analysis: {
          id: 'analysis-1',
          name: 'Quarterly customer sentiment',
          sourceUrl: 'https://maps.google.com/example',
          analysisTargetId: 'target-1',
        },
        target: {
          id: 'target-1',
          entityName: 'Detected Coffee',
          platform: 'google',
          sourceUrl: 'https://maps.google.com/example',
        },
        latestIngestion: {
          status: 'succeeded',
          errorMessage: null,
          receivedCount: 12,
          savedCount: 10,
          rejectedCount: 2,
        },
        reviews: [
          {
            id: 'review-1',
            analysisTargetId: 'target-1',
            sourceReviewId: 'source-1',
            reviewText: 'Persisted review preview.',
            rating: 4,
            reviewerName: 'Reviewer',
            reviewedAt: null,
            reviewUrl: null,
            createdAt: '2026-10-12T00:00:00.000Z',
          },
        ],
        reviewCount: 10,
        averageRating: 4.2,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      targetsApi.getAnalysis('session-token', 'analysis-1'),
    ).resolves.toMatchObject({
      id: 'target-1',
      name: 'Detected Coffee',
      analysisId: 'analysis-1',
      analysisName: 'Quarterly customer sentiment',
      ingestionStatus: 'succeeded',
      rejectedCount: 2,
      reviewCount: 10,
      averageRating: 4.2,
      reviews: [{ id: 'review-1', reviewText: 'Persisted review preview.' }],
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/analyses/analysis-1/workspace',
      expect.objectContaining({
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer session-token',
        },
      }),
    );
  });

  it('loads named saved analyses independently from their target source', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        analyses: [
          {
            id: 'analysis-1',
            name: 'Quarterly review',
            sourceUrl: 'https://www.google.com/maps/place/ReviewLens+Coffee',
            analysisTargetId: 'target-1',
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      targetsApi.listSavedAnalyses('verified-session-token'),
    ).resolves.toEqual([
      {
        id: 'analysis-1',
        name: 'Quarterly review',
        sourceReference: 'https://www.google.com/maps/place/ReviewLens+Coffee',
        analysisTargetId: 'target-1',
      },
    ]);
  });

  it('renames a saved analysis without changing its source association', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        analysis: {
          id: 'analysis/1',
          name: 'Renamed analysis',
          sourceUrl: 'https://www.google.com/maps/place/Coffee',
          analysisTargetId: 'target-1',
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      targetsApi.renameAnalysis(
        'verified-session-token',
        'analysis/1',
        'Renamed analysis',
      ),
    ).resolves.toEqual({
      id: 'analysis/1',
      name: 'Renamed analysis',
      sourceReference: 'https://www.google.com/maps/place/Coffee',
      analysisTargetId: 'target-1',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/analyses/analysis%2F1',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ name: 'Renamed analysis' }),
      }),
    );
  });

  it('creates a Save As copy with the requested name', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        analysis: {
          id: 'copy-analysis',
          name: 'Copied cafe',
          sourceUrl: 'https://www.google.com/maps/place/Coffee',
          analysisTargetId: 'copy-target',
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      targetsApi.saveAsAnalysis('token', 'source/analysis', 'Copied cafe'),
    ).resolves.toEqual({
      id: 'copy-analysis',
      name: 'Copied cafe',
      sourceReference: 'https://www.google.com/maps/place/Coffee',
      analysisTargetId: 'copy-target',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/analyses/source%2Fanalysis/save-as',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ name: 'Copied cafe' }),
      }),
    );
  });

  it('creates a target and saves its analysis with a display name', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          target: {
            id: 'target-1',
            entityName: 'Detected Coffee',
            platform: 'google',
            sourceUrl: 'https://www.google.com/maps/place/ReviewLens+Coffee',
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          analysis: {
            id: 'analysis-1',
            name: 'ReviewLens Coffee',
            sourceUrl: 'https://www.google.com/maps/place/ReviewLens+Coffee',
            analysisTargetId: 'target-1',
          },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      targetsApi.create('verified-session-token', {
        name: 'ReviewLens Coffee',
        entityName: 'Detected Coffee',
        platform: 'google_maps',
        sourceReference: 'https://www.google.com/maps/place/ReviewLens+Coffee',
      }),
    ).resolves.toMatchObject({
      target: { id: 'target-1', name: 'Detected Coffee' },
      analysis: { id: 'analysis-1', name: 'ReviewLens Coffee' },
    });

    expect(fetchMock).toHaveBeenCalledWith('/api/analysis-targets', {
      method: 'POST',
      body: JSON.stringify({
        entityName: 'Detected Coffee',
        platform: 'google',
        sourceUrl: 'https://www.google.com/maps/place/ReviewLens+Coffee',
      }),
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer verified-session-token',
      },
    });
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/analyses', {
      method: 'POST',
      body: JSON.stringify({
        name: 'ReviewLens Coffee',
        analysisTargetId: 'target-1',
      }),
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer verified-session-token',
      },
    });
  });

  it('shows backend validation details instead of failing silently', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse(
          {
            error: 'Analysis target input is invalid.',
            issues: [{ message: 'Source URL is required.' }],
          },
          400,
        ),
      ),
    );

    await expect(
      targetsApi.create('verified-session-token', {
        name: 'ReviewLens Coffee',
        entityName: 'Google Maps place',
        platform: 'google_maps',
        sourceReference: '',
      }),
    ).rejects.toThrow('Source URL is required.');
  });

  it('loads a target workspace and maps its import status and reviews', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        target: {
          id: 'target/1',
          entityName: 'ReviewLens Coffee',
          platform: 'google',
          sourceUrl: 'https://maps.google.com/example',
        },
        latestIngestion: {
          status: 'failed',
          errorMessage: 'Provider unavailable.',
        },
        reviews: [
          {
            id: 'review-1',
            reviewText: 'Great coffee.',
            rating: 5,
            reviewerName: 'Sam',
            reviewedAt: null,
            reviewUrl: null,
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(targetsApi.get('token', 'target/1')).resolves.toMatchObject({
      id: 'target/1',
      name: 'ReviewLens Coffee',
      ingestionStatus: 'failed',
      ingestionError: 'Provider unavailable.',
      reviews: [{ id: 'review-1', reviewText: 'Great coffee.' }],
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/analysis-targets/target%2F1',
      expect.objectContaining({
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token',
        },
      }),
    );
  });

  it('defaults missing workspace reviews to an empty list', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          target: {
            id: 'target-1',
            entityName: 'ReviewLens Coffee',
            platform: 'google',
            sourceUrl: 'https://maps.google.com/example',
          },
          latestIngestion: null,
        }),
      ),
    );

    await expect(targetsApi.get('token', 'target-1')).resolves.toMatchObject({
      ingestionStatus: undefined,
      ingestionError: undefined,
      reviews: [],
    });
  });

  it('submits ingestion and review questions to the selected target', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          attempt: { status: 'succeeded', errorMessage: null },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ answer: 'Customers like it.' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(targetsApi.ingest('token', 'target/1')).resolves.toEqual({
      attempt: { status: 'succeeded', errorMessage: null },
    });
    await expect(
      targetsApi.ask('token', 'target/1', 'What do customers like?'),
    ).resolves.toEqual({ answer: 'Customers like it.' });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/api/analysis-targets/target%2F1/ingestions',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({}),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/api/analysis-targets/target%2F1/questions',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ question: 'What do customers like?' }),
      }),
    );
  });

  it('uses the server error when validation issues are absent', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse({ error: 'The target could not be loaded.' }, 500),
        ),
    );

    await expect(targetsApi.list('token')).rejects.toThrow(
      'The target could not be loaded.',
    );
  });

  it('falls back to the HTTP status when the error response is not JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('not json', { status: 502 })),
    );

    await expect(targetsApi.list('token')).rejects.toThrow(
      'Request failed (502).',
    );
  });

  it('deletes a saved place using the authenticated endpoint and accepts 204 No Content', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      targetsApi.remove('session-token', 'place/id'),
    ).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith('/api/analysis-targets/place%2Fid', {
      method: 'DELETE',
      body: '{}',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer session-token',
      },
    });
  });

  it('does not silently swallow a failed delete', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse({ error: 'Analysis target was not found.' }, 404),
        ),
    );
    await expect(
      targetsApi.remove('token', 'other-user-target'),
    ).rejects.toThrow('Analysis target was not found.');
  });
});
