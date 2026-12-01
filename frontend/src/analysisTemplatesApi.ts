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
