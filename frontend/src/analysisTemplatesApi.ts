import { request } from './apiClient';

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
