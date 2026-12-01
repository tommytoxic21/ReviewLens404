import { request } from './apiClient';
import type { QaResponse } from './targetsApi';

export type TemplateQuestionResult = { position: number; question: string } & (
  | { status: 'answered' | 'insufficient_evidence'; response: QaResponse }
  | { status: 'failed'; error: { code: 'QUESTION_FAILED'; message: string } }
);

export interface TemplateExecution {
  id: string;
  template: Pick<AnalysisTemplate, 'id' | 'name' | 'questions' | 'updatedAt'>;
  analysisTargetId: string;
  dataset: { totalReviews: number; reviewsUsed: number };
  startedAt: string;
  completedAt: string;
  status: 'completed' | 'partial_failure' | 'failed';
  results: TemplateQuestionResult[];
}

export interface AnalysisTemplateInput {
  name: string;
  questions: string[];
}

export interface AnalysisTemplate extends AnalysisTemplateInput {
  id: string;
  createdAt: string;
  updatedAt: string;
}

const path = '/api/analysis-templates';

export interface SavedTemplateRun {
  execution: TemplateExecution;
  savedAt: string;
}
export interface TemplateRunSummary {
  id: string;
  templateName: string;
  status: TemplateExecution['status'];
  completedAt: string;
  savedAt: string;
}
const runPath = (targetId: string) =>
  `/api/analysis-targets/${encodeURIComponent(targetId)}/template-runs`;

export const templateRunsApi = {
  save: async (
    token: string,
    targetId: string,
    executionId: string,
    signal?: AbortSignal,
  ): Promise<SavedTemplateRun> => {
    const result = await request<{ run: SavedTemplateRun }>(
      runPath(targetId),
      token,
      { method: 'POST', body: JSON.stringify({ executionId }), signal },
    );
    return result.run;
  },
  list: async (
    token: string,
    targetId: string,
    signal?: AbortSignal,
  ): Promise<TemplateRunSummary[]> => {
    const result = await request<{ runs: TemplateRunSummary[] }>(
      runPath(targetId),
      token,
      { signal, cache: 'no-store' },
    );
    return result.runs;
  },
  get: async (
    token: string,
    targetId: string,
    runId: string,
    signal?: AbortSignal,
  ): Promise<SavedTemplateRun> => {
    const result = await request<{ run: SavedTemplateRun }>(
      `${runPath(targetId)}/${encodeURIComponent(runId)}`,
      token,
      { signal, cache: 'no-store' },
    );
    return result.run;
  },
  remove: (
    token: string,
    targetId: string,
    runId: string,
    signal?: AbortSignal,
  ): Promise<void> =>
    request(`${runPath(targetId)}/${encodeURIComponent(runId)}`, token, {
      method: 'DELETE',
      signal,
    }),
};

export const analysisTemplatesApi = {
  execute: async (
    token: string,
    targetId: string,
    templateId: string,
    signal?: AbortSignal,
  ): Promise<TemplateExecution> => {
    const result = await request<{ execution: TemplateExecution }>(
      `/api/analysis-targets/${encodeURIComponent(targetId)}/template-executions`,
      token,
      { method: 'POST', body: JSON.stringify({ templateId }), signal },
    );
    return result.execution;
  },
  list: async (
    token: string,
    signal?: AbortSignal,
  ): Promise<AnalysisTemplate[]> => {
    const result = await request<{ templates: AnalysisTemplate[] }>(
      path,
      token,
      { signal, cache: 'no-store' },
    );
    return result.templates;
  },
  get: async (token: string, id: string): Promise<AnalysisTemplate> => {
    const result = await request<{ template: AnalysisTemplate }>(
      `${path}/${encodeURIComponent(id)}`,
      token,
      { cache: 'no-store' },
    );
    return result.template;
  },
  create: async (
    token: string,
    input: AnalysisTemplateInput,
  ): Promise<AnalysisTemplate> => {
    const result = await request<{ template: AnalysisTemplate }>(path, token, {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return result.template;
  },
  update: async (
    token: string,
    id: string,
    input: Partial<AnalysisTemplateInput>,
  ): Promise<AnalysisTemplate> => {
    const result = await request<{ template: AnalysisTemplate }>(
      `${path}/${encodeURIComponent(id)}`,
      token,
      { method: 'PATCH', body: JSON.stringify(input) },
    );
    return result.template;
  },
  remove: (token: string, id: string): Promise<void> =>
    request(`${path}/${encodeURIComponent(id)}`, token, { method: 'DELETE' }),
};
