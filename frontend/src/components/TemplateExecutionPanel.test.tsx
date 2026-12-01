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
  templateRunsApi,
  type AnalysisTemplate,
  type TemplateExecution,
  type TemplateRunSummary,
} from '../analysisTemplatesApi';

vi.mock('../analysisTemplatesApi', () => ({
  analysisTemplatesApi: { list: vi.fn(), execute: vi.fn() },
  templateRunsApi: {
    list: vi.fn(),
    get: vi.fn(),
    save: vi.fn(),
    remove: vi.fn(),
  },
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
  vi.mocked(templateRunsApi.list).mockResolvedValue([]);
  getToken.mockResolvedValue('session');
  vi.mocked(analysisTemplatesApi.list).mockResolvedValue([template]);
  vi.mocked(analysisTemplatesApi.execute).mockResolvedValue(runResult());
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('S3-022/023 template execution and saved results', () => {
  const summary = (execution = runResult()): TemplateRunSummary => ({
    id: execution.id,
    templateName: execution.template.name,
    status: execution.status,
    completedAt: execution.completedAt,
    savedAt: execution.completedAt,
  });
  const savedRegion = () =>
    screen.getByRole('region', { name: 'Saved Template Results' });

  it('S3-023 saves a generated partial run once and reopens its persisted snapshot after remount without executing again', async () => {
    const execution = runResult('partial_failure');
    execution.results[1] = {
      position: 2,
      question: template.questions[1],
      status: 'failed',
      error: { code: 'QUESTION_FAILED', message: 'Try again.' },
    };
    vi.mocked(analysisTemplatesApi.execute).mockResolvedValue(execution);
    const pending = deferred<{
      execution: TemplateExecution;
      savedAt: string;
    }>();
    vi.mocked(templateRunsApi.save).mockReturnValue(pending.promise);
    vi.mocked(templateRunsApi.get).mockResolvedValue({
      execution,
      savedAt: execution.completedAt,
    });
    const page = render(<TemplateExecutionPanel {...props} />);
    await selectTemplate();
    run();
    await screen.findByText('Service is praised.');
    expect(screen.getByText('New execution')).toBeInTheDocument();
    vi.mocked(templateRunsApi.list).mockResolvedValue([summary(execution)]);
    const button = screen.getByRole('button', { name: 'Save result' });
    act(() => {
      button.click();
      button.click();
    });
    expect(
      screen.getByRole('button', { name: 'Saving result…' }),
    ).toBeDisabled();
    expect(screen.getByLabelText('Analysis template')).toBeDisabled();
    await waitFor(() =>
      expect(templateRunsApi.save).toHaveBeenCalledExactlyOnceWith(
        'session',
        props.targetId,
        execution.id,
        expect.any(AbortSignal),
      ),
    );
    await act(async () =>
      pending.resolve({ execution, savedAt: execution.completedAt }),
    );
    await screen.findByText('Template result saved.');
    expect(screen.getByRole('button', { name: 'Result saved' })).toBeDisabled();
    expect(screen.getByText('Saved from this session')).toBeInTheDocument();
    await within(savedRegion()).findByText(/Partially completed/);
    page.unmount();
    vi.mocked(analysisTemplatesApi.list).mockResolvedValue([]);
    render(<TemplateExecutionPanel {...props} canRun={false} />);
    fireEvent.click(
      await within(savedRegion()).findByRole('button', {
        name: `Open ${template.name} result`,
      }),
    );
    await screen.findByText('Historical saved result');
    const reopened = screen.getByRole('region', {
      name: 'Saved template execution',
    });
    expect(
      within(reopened).getByText('Service is praised.'),
    ).toBeInTheDocument();
    expect(within(reopened).getByRole('alert')).toHaveTextContent(
      'Question failed',
    );
    expect(analysisTemplatesApi.execute).toHaveBeenCalledTimes(1);
    expect(templateRunsApi.get).toHaveBeenCalledWith(
      'session',
      props.targetId,
      execution.id,
      expect.any(AbortSignal),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Close saved result' }));
    expect(
      screen.queryByText('Historical saved result'),
    ).not.toBeInTheDocument();
  });

  it.each([new Error('Save unavailable'), null])(
    'S3-023 retains generated answers on save failure and permits retry (%s)',
    async (failure) => {
      vi.mocked(templateRunsApi.save)
        .mockRejectedValueOnce(failure)
        .mockResolvedValueOnce({
          execution: runResult(),
          savedAt: template.createdAt,
        });
      render(<TemplateExecutionPanel {...props} />);
      await selectTemplate();
      run();
      await screen.findByText('Service is praised.');
      fireEvent.click(screen.getByRole('button', { name: 'Save result' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        failure instanceof Error
          ? failure.message
          : 'Could not save this result.',
      );
      expect(screen.getByText('Service is praised.')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Save result' }));
      await screen.findByText('Template result saved.');
      expect(analysisTemplatesApi.execute).toHaveBeenCalledOnce();
    },
  );

  it.each([new Error('History unavailable'), null])(
    'S3-023 retries saved-list failures independently of an empty template library (%s)',
    async (failure) => {
      vi.mocked(analysisTemplatesApi.list).mockResolvedValue([]);
      vi.mocked(templateRunsApi.list)
        .mockRejectedValueOnce(failure)
        .mockResolvedValueOnce([]);
      render(<TemplateExecutionPanel {...props} />);
      expect(await within(savedRegion()).findByRole('alert')).toHaveTextContent(
        failure instanceof Error
          ? failure.message
          : 'Could not load saved template results.',
      );
      fireEvent.click(
        within(savedRegion()).getByRole('button', {
          name: 'Retry saved results',
        }),
      );
      await within(savedRegion()).findByText('No saved template results yet.');
    },
  );

  it('S3-023 preserves historical evidence notices, confirms deletion, handles failures, and deletes only the selected result', async () => {
    const execution = runResult();
    const result = execution.results[0];
    if (result.status === 'failed') throw new Error('Expected evidence');
    result.response.evidence![0].availability = 'changed';
    const other = {
      ...summary(),
      id: 'other-run',
      templateName: 'Other template',
      status: 'failed' as const,
    };
    vi.mocked(templateRunsApi.list).mockResolvedValue([summary(), other]);
    vi.mocked(templateRunsApi.get)
      .mockRejectedValueOnce(new Error('Read unavailable'))
      .mockRejectedValueOnce(null)
      .mockResolvedValue({ execution, savedAt: template.createdAt });
    vi.mocked(templateRunsApi.remove)
      .mockRejectedValueOnce(new Error('Delete unavailable'))
      .mockResolvedValue(undefined);
    const confirm = vi
      .spyOn(window, 'confirm')
      .mockReturnValueOnce(false)
      .mockReturnValue(true);
    render(<TemplateExecutionPanel {...props} />);
    const open = await within(savedRegion()).findByRole('button', {
      name: `Open ${template.name} result`,
    });
    expect(within(savedRegion()).getByText(/Completed/)).toBeInTheDocument();
    expect(within(savedRegion()).getByText(/Failed/)).toBeInTheDocument();
    fireEvent.click(open);
    expect(await within(savedRegion()).findByRole('alert')).toHaveTextContent(
      'Read unavailable',
    );
    fireEvent.click(open);
    await waitFor(() =>
      expect(within(savedRegion()).getByRole('alert')).toHaveTextContent(
        'Could not update saved template results.',
      ),
    );
    fireEvent.click(open);
    await screen.findByText('Historical saved result');
    expect(
      screen.getAllByText('Changed since this answer. Saved version shown.')
        .length,
    ).toBeGreaterThan(0);
    const removeOther = within(savedRegion()).getByRole('button', {
      name: 'Delete Other template result',
    });
    fireEvent.click(removeOther);
    expect(templateRunsApi.remove).not.toHaveBeenCalled();
    fireEvent.click(removeOther);
    expect(await within(savedRegion()).findByRole('alert')).toHaveTextContent(
      'Delete unavailable',
    );
    fireEvent.click(removeOther);
    await within(savedRegion()).findByText('Saved template result deleted.');
    expect(screen.getByText('Historical saved result')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Delete Other template result' }),
    ).not.toBeInTheDocument();
    fireEvent.click(
      within(savedRegion()).getByRole('button', {
        name: `Delete ${template.name} result`,
      }),
    );
    await within(savedRegion()).findByText('No saved template results yet.');
    expect(
      screen.queryByText('Historical saved result'),
    ).not.toBeInTheDocument();
    expect(confirm).toHaveBeenCalledWith(
      expect.stringContaining('template and reviews will be kept'),
    );
    expect(analysisTemplatesApi.execute).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it('S3-023 clears the generated view if its saved result is deleted', async () => {
    vi.mocked(templateRunsApi.save).mockResolvedValue({
      execution: runResult(),
      savedAt: template.createdAt,
    });
    vi.mocked(templateRunsApi.remove).mockResolvedValue(undefined);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<TemplateExecutionPanel {...props} />);
    await selectTemplate();
    run();
    await screen.findByText('Service is praised.');
    vi.mocked(templateRunsApi.list).mockResolvedValue([summary()]);
    fireEvent.click(screen.getByRole('button', { name: 'Save result' }));
    fireEvent.click(
      await within(savedRegion()).findByRole('button', {
        name: `Delete ${template.name} result`,
      }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('region', { name: 'Template execution results' }),
      ).not.toBeInTheDocument(),
    );
    expect(
      screen.queryByRole('button', { name: 'Save result' }),
    ).not.toBeInTheDocument();
    confirm.mockRestore();
  });

  it.each(
    (['save', 'open', 'delete', 'list'] as const).flatMap((action) =>
      (['resolve', 'reject'] as const).map((outcome) => ({ action, outcome })),
    ),
  )(
    'S3-023 ignores late $action $outcome when switching analyses',
    async ({ action, outcome }) => {
      const pending = deferred<never>();
      const page = render(<TemplateExecutionPanel {...props} />);
      if (action === 'save') {
        await selectTemplate();
        run();
        await screen.findByText('Service is praised.');
        vi.mocked(templateRunsApi.save).mockReturnValue(pending.promise);
        fireEvent.click(screen.getByRole('button', { name: 'Save result' }));
        await waitFor(() =>
          expect(templateRunsApi.save).toHaveBeenCalledOnce(),
        );
      } else {
        page.unmount();
        vi.mocked(templateRunsApi.list).mockReset().mockResolvedValue([]);
        if (action === 'list')
          vi.mocked(templateRunsApi.list).mockReturnValueOnce(pending.promise);
        else vi.mocked(templateRunsApi.list).mockResolvedValueOnce([summary()]);
        const replacement = render(<TemplateExecutionPanel {...props} />);
        if (action === 'open' || action === 'delete') {
          const method =
            action === 'open' ? templateRunsApi.get : templateRunsApi.remove;
          vi.mocked(method).mockReturnValue(pending.promise);
          vi.spyOn(window, 'confirm').mockReturnValue(true);
          const button = await within(savedRegion()).findByRole('button', {
            name: `${action === 'open' ? 'Open' : 'Delete'} ${template.name} result`,
          });
          act(() => {
            button.click();
            button.click();
          });
          await waitFor(() => expect(method).toHaveBeenCalledOnce());
        } else
          await waitFor(() =>
            expect(templateRunsApi.list).toHaveBeenCalledOnce(),
          );
        replacement.rerender(
          <TemplateExecutionPanel {...props} targetId="target-b" />,
        );
        await act(async () =>
          outcome === 'reject'
            ? pending.reject(new Error('Stale history error'))
            : pending.resolve(
                (action === 'list'
                  ? [summary()]
                  : action === 'delete'
                    ? undefined
                    : {
                        execution: runResult(),
                        savedAt: template.createdAt,
                      }) as never,
              ),
        );
        expect(
          screen.queryByText('Historical saved result'),
        ).not.toBeInTheDocument();
        expect(
          screen.queryByText('Saved template result deleted.'),
        ).not.toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(
          screen.queryByRole('button', {
            name: `Open ${template.name} result`,
          }),
        ).not.toBeInTheDocument();
        vi.restoreAllMocks();
        return;
      }
      page.rerender(<TemplateExecutionPanel {...props} targetId="target-b" />);
      await act(async () =>
        outcome === 'reject'
          ? pending.reject(new Error('Stale save error'))
          : pending.resolve({
              execution: runResult(),
              savedAt: template.createdAt,
            } as never),
      );
      expect(
        screen.queryByText('Template result saved.'),
      ).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    },
  );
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
    expect(
      screen.getByText('Loading available templates…'),
    ).toBeInTheDocument();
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
      within(results).getByText(/Save them to reopen later/),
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
