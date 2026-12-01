export interface ReviewEvidence {
  id: string;
  rating: number;
  text: string;
  reviewedAt: string | null;
  // Older history stored context-wide evidence without these fields.
  analysisTargetId?: string;
  sourceReviewId?: string | null;
  reviewerName?: string | null;
  reviewUrl?: string | null;
  availability?: 'changed' | 'unavailable';
}

export interface QaResponse {
  status: 'answered' | 'insufficient_evidence';
  answer: string;
  reviewsUsed: number;
  totalReviews: number;
  evidence?: ReviewEvidence[];
  supportingReviews?: ReviewEvidence[];
}

export interface QaHistoryEntry {
  id: string;
  analysisTargetId: string;
  question: string;
  response: QaResponse;
  createdAt: string;
}

export interface AnalysisTarget {
  id: string;
  name: string;
  analysisId?: string;
  analysisName?: string;
  platform: string;
  sourceReference: string;
  ingestionStatus?: string | null;
  ingestionError?: string | null;
  rejectedCount?: number;
  reviewCount?: number;
  averageRating?: number | null;
  reviews?: Review[];
}

export interface SavedAnalysis {
  id: string;
  name: string;
  sourceReference: string;
  analysisTargetId: string;
}

export interface Review {
  id: string;
  reviewText: string;
  rating: number;
  reviewerName: string | null;
  reviewedAt: string | null;
  reviewUrl: string | null;
  createdAt?: string | null;
}

export interface ReviewDataset {
  reviews: Review[];
  reviewCount: number;
}

export interface ReviewFilters {
  minRating?: number;
  maxRating?: number;
  startDate?: string;
  endDate?: string;
}

interface ApiAnalysisTarget {
  id: string;
  entityName: string;
  platform: string;
  sourceUrl: string;
}

interface ApiSavedAnalysis {
  id: string;
  name: string;
  sourceUrl: string;
  analysisTargetId: string;
}

interface ApiIngestionAttempt {
  status: string;
  errorMessage: string | null;
  rejectedCount: number;
  savedCount?: number;
}

export interface IngestionResult {
  attempt: ApiIngestionAttempt;
  updatedCount?: number;
  dataset?: { reviewCount: number; averageRating: number | null };
}

interface ApiTargetWorkspace {
  target: ApiAnalysisTarget;
  latestIngestion: ApiIngestionAttempt | null;
  reviews?: Review[];
}

interface ApiAnalysisWorkspace extends ApiTargetWorkspace {
  analysis: ApiSavedAnalysis;
  reviewCount: number;
  averageRating: number | null;
}

export interface NewAnalysisTarget {
  name: string;
  entityName: string;
  platform: 'google_maps';
  sourceReference: string;
}

function toAnalysisTarget(
  target: ApiAnalysisTarget,
  ingestionAttempt?: ApiIngestionAttempt | null,
): AnalysisTarget {
  return {
    id: target.id,
    name: target.entityName,
    platform: target.platform,
    sourceReference: target.sourceUrl,
    ingestionStatus: ingestionAttempt?.status,
    ingestionError: ingestionAttempt?.errorMessage,
    rejectedCount: ingestionAttempt?.rejectedCount,
  };
}

async function request<T>(
  path: string,
  token: string,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...init?.headers,
    },
  });

  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);

    const bodyRecord =
      body && typeof body === 'object'
        ? (body as Record<string, unknown>)
        : undefined;

    const issueMessage =
      bodyRecord && Array.isArray(bodyRecord.issues)
        ? bodyRecord.issues
            .flatMap((issue) =>
              issue &&
              typeof issue === 'object' &&
              'message' in issue &&
              typeof issue.message === 'string'
                ? [issue.message]
                : [],
            )
            .join(' ')
        : '';

    const message =
      issueMessage ||
      (bodyRecord && typeof bodyRecord.error === 'string'
        ? bodyRecord.error
        : `Request failed (${response.status}).`);

    throw new Error(message);
  }

  if (response.status === 204) return undefined as T;

  return response.json() as Promise<T>;
}

// Keep pending Q&A writes separate for each AnalysisTarget.
const pendingQaWrites = new Map<string, Promise<unknown>>();

function queueQaWrite<T>(
  targetId: string,
  write: () => Promise<T>,
): Promise<T> {
  const previous = pendingQaWrites.get(targetId) ?? Promise.resolve();

  const current = previous.catch(() => undefined).then(write);

  pendingQaWrites.set(targetId, current);

  return current.finally(() => {
    if (pendingQaWrites.get(targetId) === current) {
      pendingQaWrites.delete(targetId);
    }
  });
}

export const targetsApi = {
  listReviews: (
    token: string,
    targetId: string,
    signal?: AbortSignal,
    filters: ReviewFilters = {},
  ) => {
    const query = new URLSearchParams();
    for (const name of [
      'minRating',
      'maxRating',
      'startDate',
      'endDate',
    ] as const) {
      if (filters[name] !== undefined) query.set(name, String(filters[name]));
    }
    return request<ReviewDataset>(
      `/api/analysis-targets/${encodeURIComponent(targetId)}/reviews${query.size ? `?${query}` : ''}`,
      token,
      { signal, cache: 'no-store' },
    );
  },

  list: async (token: string) => {
    const response = await request<{ targets: ApiAnalysisTarget[] }>(
      '/api/analysis-targets',
      token,
    );

    return response.targets.map((target) => toAnalysisTarget(target));
  },

  listSavedAnalyses: async (token: string): Promise<SavedAnalysis[]> => {
    const response = await request<{ analyses: ApiSavedAnalysis[] }>(
      '/api/analyses',
      token,
    );

    return response.analyses.map((analysis) => ({
      id: analysis.id,
      name: analysis.name,
      sourceReference: analysis.sourceUrl,
      analysisTargetId: analysis.analysisTargetId,
    }));
  },

  renameAnalysis: async (
    token: string,
    analysisId: string,
    name: string,
  ): Promise<SavedAnalysis> => {
    const response = await request<{ analysis: ApiSavedAnalysis }>(
      `/api/analyses/${encodeURIComponent(analysisId)}`,
      token,
      {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      },
    );

    return {
      id: response.analysis.id,
      name: response.analysis.name,
      sourceReference: response.analysis.sourceUrl,
      analysisTargetId: response.analysis.analysisTargetId,
    };
  },

  saveAsAnalysis: async (
    token: string,
    analysisId: string,
    name: string,
  ): Promise<SavedAnalysis> => {
    const response = await request<{ analysis: ApiSavedAnalysis }>(
      `/api/analyses/${encodeURIComponent(analysisId)}/save-as`,
      token,
      {
        method: 'POST',
        body: JSON.stringify({ name }),
      },
    );

    return {
      id: response.analysis.id,
      name: response.analysis.name,
      sourceReference: response.analysis.sourceUrl,
      analysisTargetId: response.analysis.analysisTargetId,
    };
  },

  get: async (token: string, id: string) => {
    const response = await request<ApiTargetWorkspace>(
      `/api/analysis-targets/${encodeURIComponent(id)}`,
      token,
    );

    return {
      ...toAnalysisTarget(response.target, response.latestIngestion),
      reviews: response.reviews ?? [],
    };
  },

  getAnalysis: async (token: string, id: string): Promise<AnalysisTarget> => {
    const response = await request<ApiAnalysisWorkspace>(
      `/api/analyses/${encodeURIComponent(id)}/workspace`,
      token,
    );

    return {
      ...toAnalysisTarget(response.target, response.latestIngestion),
      analysisId: response.analysis.id,
      analysisName: response.analysis.name,
      reviewCount: response.reviewCount,
      averageRating: response.averageRating,
      reviews: response.reviews ?? [],
    };
  },

  create: async (token: string, data: NewAnalysisTarget) => {
    const response = await request<{ target: ApiAnalysisTarget }>(
      '/api/analysis-targets',
      token,
      {
        method: 'POST',
        body: JSON.stringify({
          entityName: data.entityName,
          platform: 'google',
          sourceUrl: data.sourceReference,
        }),
      },
    );

    const saved = await request<{ analysis: ApiSavedAnalysis }>(
      '/api/analyses',
      token,
      {
        method: 'POST',
        body: JSON.stringify({
          name: data.name,
          analysisTargetId: response.target.id,
        }),
      },
    );

    return {
      target: toAnalysisTarget(response.target),
      analysis: {
        id: saved.analysis.id,
        name: saved.analysis.name,
        sourceReference: saved.analysis.sourceUrl,
        analysisTargetId: saved.analysis.analysisTargetId,
      },
    };
  },

  remove: (token: string, id: string) =>
    request<void>(`/api/analysis-targets/${encodeURIComponent(id)}`, token, {
      method: 'DELETE',
      body: JSON.stringify({}),
    }),

  ingest: (token: string, id: string) =>
    request<IngestionResult>(
      `/api/analysis-targets/${encodeURIComponent(id)}/ingestions`,
      token,
      {
        method: 'POST',
        body: JSON.stringify({}),
      },
    ),

  listQaHistory: async (
    token: string,
    targetId: string,
  ): Promise<QaHistoryEntry[]> => {
    const pendingWrite = pendingQaWrites.get(targetId);

    if (pendingWrite) {
      await pendingWrite.catch(() => undefined);
    }

    const response = await request<{ history: QaHistoryEntry[] }>(
      `/api/analysis-targets/${encodeURIComponent(targetId)}/questions`,
      token,
      {
        method: 'GET',
        cache: 'no-store',
      },
    );

    return response.history;
  },

  ask: (
    token: string,
    targetId: string,
    question: string,
  ): Promise<QaResponse> =>
    queueQaWrite(targetId, async () => {
      const response = await request<QaResponse>(
        `/api/analysis-targets/${encodeURIComponent(targetId)}/questions`,
        token,
        {
          method: 'POST',
          body: JSON.stringify({ question }),
        },
      );

      return response;
    }),

  clearQaHistory: (token: string, targetId: string): Promise<void> =>
    queueQaWrite(targetId, () =>
      request<void>(
        `/api/analysis-targets/${encodeURIComponent(targetId)}/questions`,
        token,
        {
          method: 'DELETE',
          body: JSON.stringify({}),
        },
      ),
    ),
};
