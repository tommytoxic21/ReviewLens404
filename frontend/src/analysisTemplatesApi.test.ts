import { afterEach, describe, expect, it, vi } from 'vitest';
import { analysisTemplatesApi, templateRunsApi } from './analysisTemplatesApi';

const template = {
  id: 'template/id',
  name: 'Service',
  questions: ['Second topic?', 'First topic?'],
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
};
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status });

afterEach(() => vi.unstubAllGlobals());

describe('analysis template API client', () => {
  it('saves by execution ID only and lists, reopens, and deletes saved snapshots without executing AI', async () => {
    const run = {
      execution: { id: 'run/id' },
      savedAt: '2026-12-01T00:00:00Z',
    };
    const summary = { id: 'run/id', templateName: 'Original name' };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json({ run }))
      .mockResolvedValueOnce(json({ runs: [summary] }))
      .mockResolvedValueOnce(json({ run }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    const signal = new AbortController().signal;
    expect(
      await templateRunsApi.save('session', 'target/id', 'run/id', signal),
    ).toEqual(run);
    expect(await templateRunsApi.list('session', 'target/id', signal)).toEqual([
      summary,
    ]);
    expect(
      await templateRunsApi.get('session', 'target/id', 'run/id', signal),
    ).toEqual(run);
    await expect(
      templateRunsApi.remove('session', 'target/id', 'run/id', signal),
    ).resolves.toBeUndefined();
    const headers = {
      'Content-Type': 'application/json',
      Authorization: 'Bearer session',
    };
    expect(fetch.mock.calls).toEqual([
      [
        '/api/analysis-targets/target%2Fid/template-runs',
        {
          method: 'POST',
          body: JSON.stringify({ executionId: 'run/id' }),
          signal,
          headers,
        },
      ],
      [
        '/api/analysis-targets/target%2Fid/template-runs',
        { signal, cache: 'no-store', headers },
      ],
      [
        '/api/analysis-targets/target%2Fid/template-runs/run%2Fid',
        { signal, cache: 'no-store', headers },
      ],
      [
        '/api/analysis-targets/target%2Fid/template-runs/run%2Fid',
        { method: 'DELETE', signal, headers },
      ],
    ]);
  });
  it('executes only a saved template ID against the encoded target and supports cancellation', async () => {
    const execution = {
      id: 'run-id',
      analysisTargetId: 'target/id',
      results: [],
    };
    const signal = new AbortController().signal;
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json({ execution }))
      .mockResolvedValueOnce(json({ error: 'Ingest reviews first.' }, 409));
    vi.stubGlobal('fetch', fetch);
    expect(
      await analysisTemplatesApi.execute(
        'session',
        'target/id',
        template.id,
        signal,
      ),
    ).toEqual(execution);
    expect(fetch).toHaveBeenCalledWith(
      '/api/analysis-targets/target%2Fid/template-executions',
      {
        method: 'POST',
        body: JSON.stringify({ templateId: template.id }),
        signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer session',
        },
      },
    );
    await expect(
      analysisTemplatesApi.execute('session', 'target/id', template.id),
    ).rejects.toThrow('Ingest reviews first.');
  });
  it('lists and retrieves persisted templates with authentication, escaped IDs, and no caching', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json({ templates: [template] }))
      .mockResolvedValueOnce(json({ template }));
    vi.stubGlobal('fetch', fetch);
    const signal = new AbortController().signal;
    expect(await analysisTemplatesApi.list('session', signal)).toEqual([
      template,
    ]);
    expect(fetch).toHaveBeenNthCalledWith(1, '/api/analysis-templates', {
      signal,
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer session',
      },
    });
    expect(await analysisTemplatesApi.get('session', template.id)).toEqual(
      template,
    );
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      '/api/analysis-templates/template%2Fid',
      expect.objectContaining({
        cache: 'no-store',
        headers: expect.objectContaining({ Authorization: 'Bearer session' }),
      }),
    );
  });

  it('creates and patches ordered questions and accepts deletion with no response body', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json({ template }, 201))
      .mockResolvedValueOnce(json({ template }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    const input = { name: template.name, questions: template.questions };
    expect(await analysisTemplatesApi.create('session', input)).toEqual(
      template,
    );
    expect(fetch).toHaveBeenNthCalledWith(
      1,
      '/api/analysis-templates',
      expect.objectContaining({ method: 'POST', body: JSON.stringify(input) }),
    );
    expect(
      await analysisTemplatesApi.update('session', template.id, {
        questions: template.questions,
      }),
    ).toEqual(template);
    expect(fetch).toHaveBeenNthCalledWith(
      2,
      '/api/analysis-templates/template%2Fid',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ questions: template.questions }),
      }),
    );
    await expect(
      analysisTemplatesApi.remove('session', template.id),
    ).resolves.toBeUndefined();
    expect(fetch).toHaveBeenNthCalledWith(
      3,
      '/api/analysis-templates/template%2Fid',
      expect.objectContaining({
        method: 'DELETE',
        headers: expect.objectContaining({ Authorization: 'Bearer session' }),
      }),
    );
  });

  it.each([400, 401, 404, 500])(
    'surfaces backend errors (%s) instead of treating writes as successful',
    async (status) => {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockImplementation(async () =>
            json({ error: 'Template request failed.' }, status),
          ),
      );
      await expect(
        analysisTemplatesApi.create('session', {
          name: 'Name',
          questions: ['Question?'],
        }),
      ).rejects.toThrow('Template request failed.');
      await expect(
        analysisTemplatesApi.update('session', template.id, { name: 'Name' }),
      ).rejects.toThrow('Template request failed.');
      await expect(
        analysisTemplatesApi.remove('session', template.id),
      ).rejects.toThrow('Template request failed.');
    },
  );

  it('surfaces network and non-JSON server failures', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockRejectedValueOnce(new Error('Offline'))
        .mockResolvedValueOnce(new Response('Bad gateway', { status: 502 })),
    );
    await expect(analysisTemplatesApi.list('session')).rejects.toThrow(
      'Offline',
    );
    await expect(
      analysisTemplatesApi.get('session', template.id),
    ).rejects.toThrow('Request failed (502).');
  });
});
