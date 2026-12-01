import { afterEach, describe, expect, it, vi } from 'vitest';
import { targetsApi, type QaHistoryEntry } from './targetsApi';

const targetId = '11111111-1111-4111-8111-111111111111';
const secondTargetId = '33333333-3333-4333-8333-333333333333';
const token = 'test-token';

const entry: QaHistoryEntry = {
  id: '22222222-2222-4222-8222-222222222222',
  analysisTargetId: targetId,
  question: 'How is the service?',
  response: {
    status: 'answered',
    answer: 'Customers praise the friendly staff.',
    reviewsUsed: 20,
    totalReviews: 20,
    evidence: [
      {
        id: 'review-1',
        analysisTargetId: targetId,
        text: 'Friendly staff.',
        rating: 5,
        reviewedAt: '2026-11-30',
        reviewerName: 'Alex',
        sourceReviewId: 'source-1',
        reviewUrl: 'https://example.com/review',
      },
    ],
  },
  createdAt: '2026-12-01T06:44:42.864Z',
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('S3-007 Q&A history frontend API', () => {
  it('retrieves the complete history using an authenticated GET request', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ history: [entry] }), {
        status: 200,
      }),
    );

    vi.stubGlobal('fetch', fetchMock);

    const result = await targetsApi.listQaHistory(token, targetId);

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      `/api/analysis-targets/${targetId}/questions`,
      {
        method: 'GET',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
      },
    );

    expect(result).toEqual([entry]);
  });

  it('returns an empty array when the target has no history', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ history: [] }), {
        status: 200,
      }),
    );

    vi.stubGlobal('fetch', fetchMock);

    const result = await targetsApi.listQaHistory(token, targetId);

    expect(result).toEqual([]);
  });

  it('propagates an error when history retrieval is denied', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: 'Analysis target was not found.',
        }),
        {
          status: 404,
        },
      ),
    );

    vi.stubGlobal('fetch', fetchMock);

    await expect(targetsApi.listQaHistory(token, targetId)).rejects.toThrow(
      'Analysis target was not found.',
    );
  });
});

describe('S3-008 clear Q&A history frontend API', () => {
  it('clears only the selected target using an authenticated DELETE request', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 204,
      }),
    );

    vi.stubGlobal('fetch', fetchMock);

    await expect(
      targetsApi.clearQaHistory(token, targetId),
    ).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      `/api/analysis-targets/${targetId}/questions`,
      {
        method: 'DELETE',
        body: JSON.stringify({}),
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
      },
    );
  });

  it('propagates errors when history deletion fails', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: 'Analysis target was not found.',
        }),
        {
          status: 404,
        },
      ),
    );

    vi.stubGlobal('fetch', fetchMock);

    await expect(targetsApi.clearQaHistory(token, targetId)).rejects.toThrow(
      'Analysis target was not found.',
    );
  });

  it('waits for a pending question before clearing and retrieving history', async () => {
    let resolveQuestion!: (response: Response) => void;

    const pendingQuestion = new Promise<Response>((resolve) => {
      resolveQuestion = resolve;
    });

    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => pendingQuestion)
      .mockResolvedValueOnce(
        new Response(null, {
          status: 204,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ history: [] }), {
          status: 200,
        }),
      );

    vi.stubGlobal('fetch', fetchMock);

    const asking = targetsApi.ask(token, targetId, 'How is the service?');

    const clearing = targetsApi.clearQaHistory(token, targetId);

    const restoring = targetsApi.listQaHistory(token, targetId);

    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    expect(fetchMock.mock.calls[0]![1].method).toBe('POST');

    resolveQuestion(
      new Response(JSON.stringify(entry.response), {
        status: 200,
      }),
    );

    expect(await asking).toEqual(entry.response);

    await clearing;

    expect(await restoring).toEqual([]);

    expect(fetchMock.mock.calls.map((call) => call[1].method)).toEqual([
      'POST',
      'DELETE',
      'GET',
    ]);
  });

  it('does not block history requests for another target', async () => {
    let resolveQuestion!: (response: Response) => void;

    const pendingQuestion = new Promise<Response>((resolve) => {
      resolveQuestion = resolve;
    });

    const secondEntry: QaHistoryEntry = {
      ...entry,
      id: 'second-history-entry',
      analysisTargetId: secondTargetId,
    };

    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => pendingQuestion)
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            history: [secondEntry],
          }),
          {
            status: 200,
          },
        ),
      );

    vi.stubGlobal('fetch', fetchMock);

    const asking = targetsApi.ask(token, targetId, 'How is the service?');

    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    const secondHistory = await targetsApi.listQaHistory(token, secondTargetId);

    expect(secondHistory).toEqual([secondEntry]);

    expect(fetchMock.mock.calls[1]![0]).toBe(
      `/api/analysis-targets/${secondTargetId}/questions`,
    );

    expect(fetchMock.mock.calls[1]![1].method).toBe('GET');

    resolveQuestion(
      new Response(
        JSON.stringify({
          answer: 'Original target answer.',
        }),
        {
          status: 200,
        },
      ),
    );

    await asking;
  });

  it('allows history to be cleared after a previous question fails', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: 'AI service unavailable.',
          }),
          {
            status: 502,
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 204,
        }),
      );

    vi.stubGlobal('fetch', fetchMock);

    const asking = targetsApi.ask(token, targetId, 'How is the service?');

    const rejectedQuestion = expect(asking).rejects.toThrow(
      'AI service unavailable.',
    );

    const clearing = targetsApi.clearQaHistory(token, targetId);

    await rejectedQuestion;

    await expect(clearing).resolves.toBeUndefined();

    expect(fetchMock.mock.calls.map((call) => call[1].method)).toEqual([
      'POST',
      'DELETE',
    ]);
  });
});
