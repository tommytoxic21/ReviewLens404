import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import TemplateExecutionPanel from './TemplateExecutionPanel';
import {
  analysisTemplatesApi,
  type AnalysisTemplate,
  type TemplateExecution,
} from '../analysisTemplatesApi';

vi.mock('../analysisTemplatesApi', () => ({
  analysisTemplatesApi: { list: vi.fn(), execute: vi.fn() },
}));
const template: AnalysisTemplate = {
  id: 'template-1',
  name: 'Service and value',
  questions: ['How is service?', 'How is value?', 'What about parking?'],
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
};
const getToken = vi.fn();
const props = {
  targetId: 'target-a',
  canRun: true,
  suspended: false,
  getToken,
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function runResult(
  status: TemplateExecution['status'] = 'completed',
): TemplateExecution {
  const supportingReviews = Array.from({ length: 6 }, (_, i) => ({
    id: `review-${i}`,
    analysisTargetId: 'target-a',
    text: `Service review ${i}`,
    rating: 4,
    reviewedAt: null,
    reviewerName: `Reviewer ${i}`,
    sourceReviewId: `source-${i}`,
    reviewUrl: null,
  }));
  return {
    id: 'run-1',
    template,
    analysisTargetId: 'target-a',
    startedAt: template.createdAt,
    completedAt: template.createdAt,
    status,
    dataset: { reviewsUsed: 6, totalReviews: 12 },
    results: [
      {
        position: 1,
        question: template.questions[0],
        status: 'answered',
        response: {
          status: 'answered',
          answer: 'Service is praised.',
          reviewsUsed: 6,
          totalReviews: 12,
          evidence: supportingReviews.slice(0, 5),
          supportingReviews,
        },
      },
      {
        position: 2,
        question: template.questions[1],
        status: 'answered',
        response: {
          status: 'answered',
          answer: 'Value is mixed.',
          reviewsUsed: 6,
          totalReviews: 12,
          evidence: [supportingReviews[0]],
          supportingReviews: [supportingReviews[0]],
        },
      },
      {
        position: 3,
        question: template.questions[2],
        status: 'insufficient_evidence',
        response: {
          status: 'insufficient_evidence',
          answer: 'Parking is not mentioned.',
          reviewsUsed: 6,
          totalReviews: 12,
          evidence: [],
          supportingReviews: [],
        },
      },
    ],
  };
}
async function selectTemplate() {
  const select = await screen.findByLabelText('Analysis template');
  fireEvent.change(select, { target: { value: template.id } });
}
const run = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Run Template' }));
beforeEach(() => {
  vi.resetAllMocks();
  getToken.mockResolvedValue('session');
  vi.mocked(analysisTemplatesApi.list).mockResolvedValue([template]);
  vi.mocked(analysisTemplatesApi.execute).mockResolvedValue(runResult());
});
afterEach(cleanup);

describe('S3-022 template execution panel', () => {
  it('guards repeated clicks in the same render before the pending state is displayed', async () => {
    const pending = deferred<TemplateExecution>();
    vi.mocked(analysisTemplatesApi.execute).mockReturnValue(pending.promise);
    render(<TemplateExecutionPanel {...props} />);
    await selectTemplate();
    const button = screen.getByRole('button', { name: 'Run Template' });
    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() =>
      expect(analysisTemplatesApi.execute).toHaveBeenCalledOnce(),
    );
    await act(async () => pending.resolve(runResult()));
  });
  it('previews saved questions and runs once, displaying ordered answers, insufficient evidence, and expandable supporting reviews', async () => {
    const pending = deferred<TemplateExecution>();
    vi.mocked(analysisTemplatesApi.execute).mockReturnValue(pending.promise);
    render(<TemplateExecutionPanel {...props} />);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Loading available templates',
    );
    await selectTemplate();
    expect(
      screen.getAllByRole('listitem').map((item) => item.textContent),
    ).toEqual(template.questions);
    run();
    expect(
      screen.getByRole('button', { name: 'Running template…' }),
    ).toBeDisabled();
    expect(screen.getByLabelText('Analysis template')).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Executing questions in order',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Running template…' }));
    await waitFor(() =>
      expect(analysisTemplatesApi.execute).toHaveBeenCalledExactlyOnceWith(
        'session',
        'target-a',
        template.id,
        expect.any(AbortSignal),
      ),
    );
    await act(async () => pending.resolve(runResult()));
    const results = screen.getByRole('region', {
      name: 'Template execution results',
    });
    expect(
      within(results)
        .getAllByRole('heading', { level: 4 })
        .filter((heading) => template.questions.includes(heading.textContent!))
        .map((heading) => heading.textContent),
    ).toEqual(template.questions);
    expect(
      within(results).getByText('Service is praised.'),
    ).toBeInTheDocument();
    expect(within(results).getByText('Value is mixed.')).toBeInTheDocument();
    expect(
      within(results).getByText('Insufficient evidence'),
    ).toBeInTheDocument();
    expect(
      within(results).getByText('Parking is not mentioned.'),
    ).toBeInTheDocument();
    fireEvent.click(within(results).getByText('View Supporting Reviews (6)'));
    expect(
      within(
        screen.getByRole('region', {
          name: 'Supporting reviews from this run',
        }),
      ).getAllByRole('article'),
    ).toHaveLength(6);
    expect(
      within(results).getByText(/have not been saved as execution results/),
    ).toBeInTheDocument();
    expect(
      within(results).getByText(/not added to Q&A history/),
    ).toBeInTheDocument();
  });

  it.each(['partial_failure', 'failed'] as const)(
    'renders %s without hiding successful questions and allows rerunning',
    async (status) => {
      const result = runResult(status);
      result.results = result.results.map((question, index) =>
        status === 'failed' || index === 1
          ? {
              position: question.position,
              question: question.question,
              status: 'failed',
              error: { code: 'QUESTION_FAILED', message: 'Try again.' },
            }
          : question,
      );
      vi.mocked(analysisTemplatesApi.execute).mockResolvedValue(result);
      render(<TemplateExecutionPanel {...props} />);
      await selectTemplate();
      run();
      const results = await screen.findByRole('region', {
        name: 'Template execution results',
      });
      expect(within(results).getByRole('status')).toHaveTextContent(
        status === 'failed'
          ? 'All questions failed.'
          : 'Some questions failed.',
      );
      expect(within(results).getAllByRole('alert')).toHaveLength(
        status === 'failed' ? 3 : 1,
      );
      if (status === 'partial_failure')
        expect(
          within(results).getByText('Service is praised.'),
        ).toBeInTheDocument();
      vi.mocked(analysisTemplatesApi.execute).mockResolvedValue(runResult());
      run();
      await screen.findByText('Template run completed.');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    },
  );

  it.each([new Error('Server unavailable'), null])(
    'handles run failures and retry without losing the selection (%s)',
    async (error) => {
      vi.mocked(analysisTemplatesApi.execute)
        .mockRejectedValueOnce(error)
        .mockResolvedValueOnce(runResult());
      render(<TemplateExecutionPanel {...props} />);
      await selectTemplate();
      run();
      expect(await screen.findByRole('alert')).toHaveTextContent(
        error instanceof Error ? error.message : 'Could not run this template.',
      );
      expect(screen.getByLabelText('Analysis template')).toHaveValue(
        template.id,
      );
      run();
      await screen.findByText('Template run completed.');
    },
  );

  it('blocks execution without reviews, during workspace loading/import, and before selecting a template', async () => {
    const page = render(<TemplateExecutionPanel {...props} canRun={false} />);
    await selectTemplate();
    expect(screen.getByText(/Import reviews successfully/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run Template' })).toBeDisabled();
    page.rerender(<TemplateExecutionPanel {...props} suspended />);
    expect(screen.getByRole('button', { name: 'Run Template' })).toBeDisabled();
    page.rerender(<TemplateExecutionPanel {...props} />);
    fireEvent.change(screen.getByLabelText('Analysis template'), {
      target: { value: '' },
    });
    expect(screen.getByRole('button', { name: 'Run Template' })).toBeDisabled();
    expect(analysisTemplatesApi.execute).not.toHaveBeenCalled();
  });

  it.each([new Error('Expired session'), null])(
    'shows list failures and supports retry to an empty library (%s)',
    async (error) => {
      vi.mocked(analysisTemplatesApi.list)
        .mockRejectedValueOnce(error)
        .mockResolvedValueOnce([]);
      render(<TemplateExecutionPanel {...props} />);
      expect(await screen.findByRole('alert')).toHaveTextContent(
        error instanceof Error ? error.message : 'Could not load templates.',
      );
      fireEvent.click(screen.getByRole('button', { name: 'Retry templates' }));
      await screen.findByText(/No templates available/);
      expect(
        screen.queryByRole('button', { name: 'Run Template' }),
      ).not.toBeInTheDocument();
    },
  );

  it.each(['resolve', 'reject'] as const)(
    'ignores a pending execution %s when switching to another target',
    async (outcome) => {
      const pending = deferred<TemplateExecution>();
      vi.mocked(analysisTemplatesApi.execute).mockReturnValue(pending.promise);
      const page = render(<TemplateExecutionPanel {...props} />);
      await selectTemplate();
      run();
      await waitFor(() =>
        expect(analysisTemplatesApi.execute).toHaveBeenCalledOnce(),
      );
      const signal = vi.mocked(analysisTemplatesApi.execute).mock.calls[0][3];
      page.rerender(<TemplateExecutionPanel {...props} targetId="target-b" />);
      await screen.findByLabelText('Analysis template');
      expect(signal?.aborted).toBe(true);
      await act(async () =>
        outcome === 'resolve'
          ? pending.resolve(runResult())
          : pending.reject(new Error('Old target failure')),
      );
      expect(
        screen.queryByRole('region', { name: 'Template execution results' }),
      ).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByLabelText('Analysis template')).toHaveValue('');
    },
  );

  it('clears completed answers on selection change and refuses to display a mismatched target response', async () => {
    vi.mocked(analysisTemplatesApi.list).mockResolvedValue([
      template,
      { ...template, id: 'second', name: 'Other template' },
    ]);
    render(<TemplateExecutionPanel {...props} />);
    await selectTemplate();
    run();
    await screen.findByText('Template run completed.');
    fireEvent.change(screen.getByLabelText('Analysis template'), {
      target: { value: 'second' },
    });
    expect(
      screen.queryByRole('region', { name: 'Template execution results' }),
    ).not.toBeInTheDocument();
    vi.mocked(analysisTemplatesApi.execute).mockResolvedValue({
      ...runResult(),
      analysisTargetId: 'target-b',
    });
    run();
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Run Template' }),
      ).toBeEnabled(),
    );
    expect(screen.queryByText('Service is praised.')).not.toBeInTheDocument();
  });

  it.each(['resolve', 'reject'] as const)(
    'ignores a pending template list %s after navigation',
    async (outcome) => {
      const pending = deferred<AnalysisTemplate[]>();
      vi.mocked(analysisTemplatesApi.list)
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValueOnce([]);
      const page = render(<TemplateExecutionPanel {...props} />);
      await waitFor(() =>
        expect(analysisTemplatesApi.list).toHaveBeenCalledOnce(),
      );
      page.rerender(<TemplateExecutionPanel {...props} targetId="target-b" />);
      await screen.findByText(/No templates available/);
      await act(async () =>
        outcome === 'resolve'
          ? pending.resolve([template])
          : pending.reject(new Error('Stale list error')),
      );
      expect(
        screen.queryByLabelText('Analysis template'),
      ).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    },
  );

  it('does not execute when navigation occurs before token retrieval finishes', async () => {
    const pending = deferred<string>();
    const page = render(<TemplateExecutionPanel {...props} />);
    await selectTemplate();
    getToken.mockReturnValueOnce(pending.promise);
    run();
    page.unmount();
    await act(async () => pending.resolve('late-token'));
    expect(analysisTemplatesApi.execute).not.toHaveBeenCalled();
  });
});
