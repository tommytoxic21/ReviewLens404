import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import App from './App';
import { targetsApi } from './targetsApi';
import { analysisTemplatesApi, templateRunsApi } from './analysisTemplatesApi';
import type {
  AnalysisTarget,
  QaHistoryEntry,
  ReviewDataset,
} from './targetsApi';

const authState = vi.hoisted(() => ({
  signedIn: false,
  getToken: async () => 'test-token',
}));

vi.mock('./analysisTemplatesApi', () => ({
  analysisTemplatesApi: { list: vi.fn(), execute: vi.fn() },
  templateRunsApi: {
    list: vi.fn(),
    get: vi.fn(),
    save: vi.fn(),
    remove: vi.fn(),
  },
}));

vi.mock('@clerk/clerk-react', () => ({
  SignedIn: ({ children }: { children: ReactNode }) =>
    authState.signedIn ? <>{children}</> : null,
  SignedOut: ({ children }: { children: ReactNode }) =>
    authState.signedIn ? null : <>{children}</>,
  SignInButton: ({ children }: { children?: ReactNode }) => <>{children}</>,
  UserButton: () => null,
  useAuth: () => ({ getToken: authState.getToken }),
}));

vi.mock('./targetsApi', () => ({
  targetsApi: {
    list: vi.fn(),
    listReviews: vi.fn(),
    listSavedAnalyses: vi.fn(),
    get: vi.fn(),
    getAnalysis: vi.fn(),
    create: vi.fn(),
    renameAnalysis: vi.fn(),
    saveAsAnalysis: vi.fn(),
    ingest: vi.fn(),
    remove: vi.fn(),
    ask: vi.fn(),
    listQaHistory: vi.fn(),
    clearQaHistory: vi.fn(),
  },
}));

function makeTarget(
  overrides: Partial<AnalysisTarget> = {},
): AnalysisTarget & { reviews: NonNullable<AnalysisTarget['reviews']> } {
  return {
    id: 'target-1',
    name: 'Joe’s Pizza',
    platform: 'google',
    sourceReference: 'https://www.google.com/maps/place/example',
    reviews: [],
    ...overrides,
  };
}

function makeSavedAnalysis(target: AnalysisTarget, name = target.name) {
  return {
    id: `analysis-${target.id}`,
    name,
    sourceReference: target.sourceReference,
    analysisTargetId: target.id,
  };
}

function mockReviewDatasets(...targets: AnalysisTarget[]) {
  vi.mocked(targetsApi.listReviews).mockImplementation(async (_token, id) => {
    const reviews = targets.find((target) => target.id === id)?.reviews ?? [];
    return { reviews, reviewCount: reviews.length };
  });
}

function makeQaHistoryEntry(targetId: string, answer: string): QaHistoryEntry {
  return {
    id: `history-${targetId}`,
    analysisTargetId: targetId,
    question: 'How is the service?',
    response: {
      status: 'answered',
      answer,
      reviewsUsed: 1,
      totalReviews: 1,
    },
    createdAt: '2026-12-01T06:44:42.864Z',
  };
}

beforeEach(() => {
  vi.mocked(templateRunsApi.list).mockResolvedValue([]);
  vi.mocked(analysisTemplatesApi.list).mockResolvedValue([]);
  vi.mocked(targetsApi.listReviews).mockReset();
  mockReviewDatasets();
  vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([]);
  vi.mocked(targetsApi.listQaHistory).mockReset();
  vi.mocked(targetsApi.listQaHistory).mockResolvedValue([]);
  vi.mocked(targetsApi.clearQaHistory).mockReset();
  vi.mocked(targetsApi.clearQaHistory).mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  authState.signedIn = false;
  vi.clearAllMocks();
  vi.restoreAllMocks();
  window.history.replaceState({}, '', '/');
});

describe('App', () => {
  it('S3-022 runs the selected template against the active saved analysis target without using ordinary Q&A', async () => {
    authState.signedIn = true;
    window.history.replaceState({}, '', '/analyses/saved-template-analysis');
    const target = makeTarget({
      id: 'template-target',
      analysisId: 'saved-template-analysis',
      reviewCount: 6,
      ingestionStatus: 'succeeded',
    });
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.getAnalysis).mockResolvedValue(target);
    const template = {
      id: 'saved-template',
      name: 'Review questions',
      questions: ['How is service?'],
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    };
    vi.mocked(analysisTemplatesApi.list).mockResolvedValue([template]);
    vi.mocked(analysisTemplatesApi.execute).mockResolvedValue({
      id: 'run',
      template,
      analysisTargetId: target.id,
      dataset: { reviewsUsed: 6, totalReviews: 6 },
      startedAt: template.createdAt,
      completedAt: template.createdAt,
      status: 'completed',
      results: [
        {
          position: 1,
          question: template.questions[0],
          status: 'insufficient_evidence',
          response: {
            status: 'insufficient_evidence',
            answer: 'Service is not mentioned.',
            reviewsUsed: 6,
            totalReviews: 6,
          },
        },
      ],
    });
    render(<App />);
    await screen.findByText('No saved questions yet.');
    const historyLoads = vi.mocked(targetsApi.listQaHistory).mock.calls.length;
    fireEvent.change(await screen.findByLabelText('Analysis template'), {
      target: { value: template.id },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Run Template' }));
    await screen.findByText('Service is not mentioned.');
    expect(analysisTemplatesApi.execute).toHaveBeenCalledWith(
      'test-token',
      target.id,
      template.id,
      expect.any(AbortSignal),
    );
    expect(targetsApi.ask).not.toHaveBeenCalled();
    expect(targetsApi.listQaHistory).toHaveBeenCalledTimes(historyLoads);
    expect(
      screen.getByRole('heading', { name: 'Customer Reviews' }),
    ).toBeInTheDocument();
  });
  it.each(['success', 'failure'])(
    'S3-016 preserves applied filters when an import ends in %s without filtering Q&A',
    async (outcome) => {
      authState.signedIn = true;
      window.history.replaceState({}, '', '/analyses/analysis-filtered');
      const review = {
        id: 'old',
        reviewText: 'Old four-star review',
        rating: 4,
        reviewerName: null,
        reviewedAt: '2026-01-10',
        reviewUrl: null,
      };
      const target = makeTarget({
        analysisId: 'analysis-filtered',
        reviews: [review],
        reviewCount: 1,
      });
      const updated = {
        ...review,
        id: 'new',
        reviewText: 'Current five-star review',
        rating: 5,
      };
      vi.mocked(targetsApi.list).mockResolvedValue([target]);
      vi.mocked(targetsApi.getAnalysis)
        .mockResolvedValueOnce(target)
        .mockResolvedValue({
          ...target,
          reviews: [review, updated],
          reviewCount: 2,
        });
      vi.mocked(targetsApi.listReviews)
        .mockResolvedValueOnce({ reviews: [review], reviewCount: 1 })
        .mockResolvedValueOnce({ reviews: [], reviewCount: 0 })
        .mockResolvedValue({ reviews: [updated], reviewCount: 1 });
      vi.mocked(targetsApi.listQaHistory).mockResolvedValue([
        makeQaHistoryEntry(target.id, 'Previously saved answer'),
      ]);
      if (outcome === 'success')
        vi.mocked(targetsApi.ingest).mockResolvedValue({
          attempt: {
            status: 'succeeded',
            errorMessage: null,
            rejectedCount: 0,
          },
        });
      else
        vi.mocked(targetsApi.ingest).mockRejectedValue(
          new Error('Provider unavailable.'),
        );
      render(<App />);
      await screen.findByText('Old four-star review');
      await screen.findByText('Previously saved answer');
      fireEvent.change(screen.getByLabelText('Minimum rating'), {
        target: { value: '5' },
      });
      fireEvent.change(screen.getByLabelText('Start date'), {
        target: { value: '2026-01-01' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
      await screen.findByText('No reviews match these filters');
      expect(targetsApi.listReviews).toHaveBeenLastCalledWith(
        'test-token',
        target.id,
        expect.any(AbortSignal),
        { minRating: 5, startDate: '2026-01-01' },
      );
      expect(
        screen.queryByText('Old four-star review'),
      ).not.toBeInTheDocument();
      expect(screen.getByLabelText(/your question/i)).toBeEnabled();
      expect(screen.getByText('Previously saved answer')).toBeInTheDocument();
      expect(targetsApi.ingest).not.toHaveBeenCalled();
      expect(targetsApi.ask).not.toHaveBeenCalled();
      expect(targetsApi.clearQaHistory).not.toHaveBeenCalled();
      expect(targetsApi.listQaHistory).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole('button', { name: 'Import reviews' }));
      await screen.findByText('Current five-star review');
      expect(
        screen.queryByText('Old four-star review'),
      ).not.toBeInTheDocument();
      expect(screen.getByLabelText('Minimum rating')).toHaveValue('5');
      expect(screen.getByLabelText('Start date')).toHaveValue('2026-01-01');
      expect(screen.getByText('1 matching review')).toBeInTheDocument();
      expect(targetsApi.listReviews).toHaveBeenLastCalledWith(
        'test-token',
        target.id,
        expect.any(AbortSignal),
        { minRating: 5, startDate: '2026-01-01' },
      );
      expect(screen.getByText('Previously saved answer')).toBeInTheDocument();
    },
  );

  it('S3-016 resets filters on analysis switches and ignores the old filtered response', async () => {
    authState.signedIn = true;
    window.history.replaceState({}, '', '/analyses/analysis-first');
    const review = {
      id: 'first',
      reviewText: 'First review',
      rating: 4,
      reviewerName: null,
      reviewedAt: null,
      reviewUrl: null,
    };
    const first = makeTarget({
      id: 'first',
      analysisId: 'analysis-first',
      reviews: [review],
    });
    const secondReview = {
      ...review,
      id: 'second',
      reviewText: 'Second analysis review',
    };
    const second = makeTarget({
      id: 'second',
      name: 'Second place',
      analysisId: 'analysis-second',
      reviews: [secondReview],
    });
    vi.mocked(targetsApi.list).mockResolvedValue([first, second]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([
      { ...makeSavedAnalysis(first), id: 'analysis-first' },
      { ...makeSavedAnalysis(second), id: 'analysis-second' },
    ]);
    vi.mocked(targetsApi.getAnalysis).mockImplementation(async (_token, id) =>
      id === 'analysis-first' ? first : second,
    );
    let resolve!: (value: ReviewDataset) => void;
    const pending = new Promise<ReviewDataset>((done) => {
      resolve = done;
    });
    vi.mocked(targetsApi.listReviews)
      .mockResolvedValueOnce({ reviews: [review], reviewCount: 1 })
      .mockImplementationOnce(() => pending)
      .mockResolvedValue({ reviews: [secondReview], reviewCount: 1 });
    render(<App />);
    await screen.findByText('First review');
    fireEvent.change(screen.getByLabelText('Maximum rating'), {
      target: { value: '2' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() =>
      expect(targetsApi.listReviews).toHaveBeenCalledTimes(2),
    );
    const signal = vi.mocked(targetsApi.listReviews).mock.calls[1][2]!;
    fireEvent.change(screen.getByRole('combobox', { name: 'Active place' }), {
      target: { value: 'second' },
    });
    await screen.findByText('Second analysis review');
    expect(signal.aborted).toBe(true);
    expect(screen.getByLabelText('Maximum rating')).toHaveValue('');
    expect(
      screen.getByText('All saved reviews · No active filters'),
    ).toBeInTheDocument();
    expect(targetsApi.listReviews).toHaveBeenLastCalledWith(
      'test-token',
      second.id,
      expect.any(AbortSignal),
      {},
    );
    await act(async () =>
      resolve({
        reviews: [{ ...review, reviewText: 'Stale first analysis match' }],
        reviewCount: 1,
      }),
    );
    expect(
      screen.queryByText('Stale first analysis match'),
    ).not.toBeInTheDocument();
    expect(screen.getByText('Second analysis review')).toBeInTheDocument();
  });

  it('shows saved-analysis names in the collection and opens their target', async () => {
    authState.signedIn = true;
    const target = makeTarget({ id: 'target-saved' });
    mockReviewDatasets(target);
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([
      {
        id: 'analysis-saved',
        name: 'Quarterly customer sentiment',
        sourceReference: target.sourceReference,
        analysisTargetId: target.id,
      },
    ]);
    vi.mocked(targetsApi.getAnalysis).mockResolvedValue({
      ...target,
      analysisId: 'analysis-saved',
      analysisName: 'Quarterly customer sentiment',
    });

    render(<App />);

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Open Quarterly customer sentiment dashboard',
      }),
    );

    expect(
      await screen.findByRole('heading', {
        name: 'Quarterly customer sentiment',
      }),
    ).toBeInTheDocument();
    expect(targetsApi.getAnalysis).toHaveBeenCalledWith(
      'test-token',
      'analysis-saved',
    );
    expect(window.location.pathname).toBe('/analyses/analysis-saved');
  });

  it('exports CSV and Markdown from the review dashboard', async () => {
    authState.signedIn = true;
    window.history.replaceState({}, '', '/analyses/analysis-dashboard');
    const reviews = Array.from({ length: 20 }, (_, index) => ({
      id: `internal-review-${index + 1}`,
      sourceReviewId: index === 19 ? null : `provider-review-${index + 1}`,
      reviewText: `Excellent service ${index + 1}`,
      rating: 5,
      reviewerName: 'Taylor',
      reviewedAt: '2026-12-01',
      reviewUrl: 'https://maps.google.com/review/dashboard',
    }));
    const target = makeTarget({
      id: 'target-dashboard',
      name: 'Dashboard place',
      reviewCount: 20,
      averageRating: 5,
      ingestionStatus: 'succeeded',
      reviews: reviews.slice(0, 8),
      analysisId: 'analysis-dashboard',
      analysisName: 'Dashboard analysis',
    });
    mockReviewDatasets({ ...target, reviews });
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([
      makeSavedAnalysis(target, 'Dashboard analysis'),
    ]);
    vi.mocked(targetsApi.getAnalysis).mockResolvedValue(target);
    vi.mocked(targetsApi.listQaHistory).mockResolvedValue([
      makeQaHistoryEntry(target.id, 'Customers are happy.'),
    ]);
    const createObjectURL = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:dashboard-export');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
      () => undefined,
    );

    render(<App />);

    await screen.findByRole('heading', { name: 'Dashboard analysis' });
    await screen.findByText('Excellent service 1');
    vi.mocked(targetsApi.listReviews).mockClear();
    vi.mocked(targetsApi.listQaHistory).mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    expect(
      screen.getAllByRole('menuitem').map((item) => item.textContent),
    ).toEqual(['CSV', 'Markdown']);

    fireEvent.click(screen.getByRole('menuitem', { name: 'CSV' }));
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledOnce());
    expect(targetsApi.listQaHistory).not.toHaveBeenCalled();
    const csvBlob = createObjectURL.mock.calls[0][0];
    if (!(csvBlob instanceof Blob)) {
      throw new Error('Expected the CSV download to be a Blob');
    }
    const csv = await csvBlob.text();
    expect(csv.split('\r\n')).toHaveLength(21);
    expect(csv).toContain('"Excellent service 20"');
    expect(csv).toContain('"provider-review-1"');
    expect(csv).not.toContain('internal-review-');
    expect(targetsApi.listReviews).toHaveBeenCalledExactlyOnceWith(
      'test-token',
      target.id,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Markdown' }));
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(2));
    expect(targetsApi.listQaHistory).toHaveBeenCalledWith(
      'test-token',
      target.id,
    );
    expect(targetsApi.listReviews).toHaveBeenCalledTimes(1);
  });

  it('reports review dashboard export failures', async () => {
    authState.signedIn = true;
    window.history.replaceState({}, '', '/analyses/analysis-export-error');
    const target = makeTarget({
      id: 'target-export-error',
      name: 'Export error place',
      analysisId: 'analysis-export-error',
      analysisName: 'Export error analysis',
    });
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([
      makeSavedAnalysis(target, 'Export error analysis'),
    ]);
    vi.mocked(targetsApi.getAnalysis).mockResolvedValue(target);
    vi.mocked(targetsApi.listQaHistory).mockResolvedValue([]);

    render(<App />);

    await screen.findByRole('heading', { name: 'Export error analysis' });
    // Finish the initial history request before assigning the export failure.
    await screen.findByText('No saved questions yet.');
    vi.mocked(targetsApi.listQaHistory).mockReset();
    vi.mocked(targetsApi.listQaHistory).mockRejectedValueOnce(
      new Error('Q&A history unavailable'),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Markdown' }));
    await waitFor(() =>
      expect(
        screen.getByText('Could not export analysis: Q&A history unavailable'),
      ).toBeInTheDocument(),
    );

    vi.mocked(targetsApi.listQaHistory).mockRejectedValueOnce(
      'Unexpected export failure',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Markdown' }));
    await waitFor(() =>
      expect(
        screen.getByText('Could not export analysis.'),
      ).toBeInTheDocument(),
    );

    const createObjectURL = vi.spyOn(URL, 'createObjectURL');
    vi.mocked(targetsApi.listReviews).mockRejectedValueOnce(
      new Error('Reviews unavailable'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'CSV' }));
    await screen.findByText('Could not export analysis: Reviews unavailable');
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('exports Markdown context and the complete CSV dataset from the collection, with retry on retrieval failure', async () => {
    authState.signedIn = true;
    const reviews = Array.from({ length: 20 }, (_, index) => ({
      id: `internal-${index + 1}`,
      sourceReviewId: `provider-${index + 1}`,
      reviewText: `Collection review ${index + 1}`,
      rating: 5,
      reviewerName: null,
      reviewedAt: null,
      reviewUrl: null,
    }));
    const target = makeTarget({
      id: 'target-markdown-export',
      name: 'Exported place',
      ingestionStatus: 'succeeded',
      reviewCount: 20,
      reviews: reviews.slice(0, 8),
      averageRating: 4.7,
      rejectedCount: 1,
    });
    const analysis = makeSavedAnalysis(target, 'Markdown analysis');
    mockReviewDatasets({ ...target, reviews });
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([analysis]);
    vi.mocked(targetsApi.getAnalysis).mockResolvedValue(target);
    vi.mocked(targetsApi.listQaHistory).mockResolvedValue([
      {
        id: 'qa-export',
        analysisTargetId: target.id,
        question: 'How is the service?',
        response: {
          status: 'answered',
          answer: 'Customers praise the service.',
          reviewsUsed: 1,
          totalReviews: 1,
          evidence: [
            {
              id: 'review-evidence',
              rating: 5,
              text: 'Friendly and quick.',
              reviewedAt: '2026-11-30',
            },
          ],
        },
        createdAt: '2026-11-30T12:00:00Z',
      },
    ]);
    const createObjectURL = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:markdown-export');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
      () => undefined,
    );

    render(<App />);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Export Markdown analysis' }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Markdown' }));

    await waitFor(() => {
      expect(targetsApi.getAnalysis).toHaveBeenCalledWith(
        'test-token',
        analysis.id,
      );
      expect(targetsApi.listQaHistory).toHaveBeenCalledWith(
        'test-token',
        target.id,
      );
      expect(createObjectURL).toHaveBeenCalledOnce();
    });
    const exportedFile = createObjectURL.mock.calls[0][0];
    if (!(exportedFile instanceof Blob)) {
      throw new Error('Expected the Markdown export to be a Blob');
    }
    const markdown = await exportedFile.text();
    expect(markdown).toContain('# Markdown analysis');
    expect(markdown).toContain('- Place: Exported place');
    expect(markdown).toContain('- Reviews: 20');
    expect(markdown).toContain('- Average rating: 4.7 / 5');
    expect(markdown).toContain('### How is the service?');
    expect(markdown).toContain('Customers praise the service.');
    expect(markdown).toContain(
      '- Review review-evidence (5/5, 2026-11-30): Friendly and quick.',
    );
    expect(targetsApi.listReviews).not.toHaveBeenCalled();

    vi.mocked(targetsApi.listReviews).mockRejectedValueOnce(
      new Error('Reviews unavailable'),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Export Markdown analysis' }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'CSV' }));
    await screen.findByText('Could not export analysis: Reviews unavailable');
    expect(createObjectURL).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole('button', { name: 'Export Markdown analysis' }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'CSV' }));
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(2));
    expect(targetsApi.listReviews).toHaveBeenLastCalledWith(
      'test-token',
      target.id,
    );
    const csv = await (createObjectURL.mock.calls[1][0] as Blob).text();
    expect(csv.split('\r\n')).toHaveLength(21);
    expect(csv).toContain('"Collection review 20"');
    expect(csv).toContain('"provider-20"');
    expect(csv).not.toContain('internal-');
  });

  it('loads all reviews independently of the saved analysis preview when opening its URL', async () => {
    authState.signedIn = true;
    window.history.replaceState({}, '', '/analyses/analysis-reload');
    const target = makeTarget({
      id: 'target-reload',
      name: 'Detected Entity',
      reviews: [
        {
          id: 'persisted-review',
          reviewText: 'Stored review, not a fresh provider result.',
          rating: 4,
          reviewerName: 'Reviewer',
          reviewedAt: null,
          reviewUrl: null,
        },
      ],
      reviewCount: 17,
      averageRating: 4.2,
      ingestionStatus: 'succeeded',
      rejectedCount: 2,
      analysisId: 'analysis-reload',
      analysisName: 'Saved display name',
    });
    mockReviewDatasets(target);
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([
      makeSavedAnalysis(target, 'Saved display name'),
    ]);
    vi.mocked(targetsApi.getAnalysis).mockResolvedValue(target);

    const completeReviews = Array.from({ length: 17 }, (_, index) => ({
      ...target.reviews[0],
      id: `persisted-${index}`,
      reviewText:
        index === 0 ? target.reviews[0].reviewText : `Beyond preview ${index}`,
    }));
    vi.mocked(targetsApi.listReviews).mockResolvedValue({
      reviews: completeReviews,
      reviewCount: 17,
    });

    render(<App />);

    expect(
      await screen.findByRole('heading', { name: 'Saved display name' }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText('Stored review, not a fresh provider result.'),
    ).toBeInTheDocument();
    expect(screen.getByText('17')).toBeInTheDocument();
    expect(screen.getByText('4.2')).toBeInTheDocument();
    expect(screen.getByText('17 reviews')).toBeInTheDocument();
    expect(screen.queryByText(/Showing a preview/)).not.toBeInTheDocument();
    expect(screen.getAllByRole('article')).toHaveLength(8);
    fireEvent.click(screen.getByRole('button', { name: 'Show more reviews' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show more reviews' }));
    expect(screen.getByText('Beyond preview 16')).toBeInTheDocument();
    expect(screen.getAllByRole('article')).toHaveLength(17);
    expect(targetsApi.listReviews).toHaveBeenCalledWith(
      'test-token',
      target.id,
      expect.any(AbortSignal),
      {},
    );
    expect(targetsApi.getAnalysis).toHaveBeenCalledWith(
      'test-token',
      'analysis-reload',
    );
    expect(targetsApi.get).not.toHaveBeenCalled();
    expect(targetsApi.ingest).not.toHaveBeenCalled();
  });

  it('opens the selected analysis after browser navigation refreshes the sidebar', async () => {
    authState.signedIn = true;
    const target = makeTarget({
      id: 'target-history',
      name: 'History entity',
      analysisId: 'analysis-history',
      analysisName: 'History selected analysis',
    });
    mockReviewDatasets(target);
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([
      {
        ...makeSavedAnalysis(target, 'History selected analysis'),
        id: 'analysis-history',
      },
    ]);
    vi.mocked(targetsApi.getAnalysis).mockResolvedValue(target);

    render(<App />);
    expect(
      await screen.findByRole('button', {
        name: 'Open History selected analysis dashboard',
      }),
    ).toBeInTheDocument();

    act(() => {
      window.history.pushState({}, '', '/analyses/analysis-history');
      window.dispatchEvent(new Event('popstate'));
    });

    expect(
      await screen.findByRole('heading', {
        name: 'History selected analysis',
      }),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/analyses/analysis-history');

    act(() => {
      window.history.pushState({}, '', '/');
      window.dispatchEvent(new Event('popstate'));
    });

    expect(
      await screen.findByRole('button', {
        name: 'Open History selected analysis dashboard',
      }),
    ).toBeInTheDocument();
  });

  it('keeps the previous workspace usable when opening another analysis fails', async () => {
    authState.signedIn = true;
    const first = makeTarget({
      id: 'target-first',
      name: 'First entity',
      analysisId: 'analysis-first',
      analysisName: 'First saved name',
      reviews: [
        {
          id: 'first-review',
          reviewText: 'First analysis persisted review.',
          rating: 5,
          reviewerName: null,
          reviewedAt: null,
          reviewUrl: null,
        },
      ],
    });
    const firstAnalysis = makeSavedAnalysis(first, 'First saved name');
    firstAnalysis.id = 'analysis-first';
    const second = makeTarget({
      id: 'target-second',
      name: 'Second entity',
      analysisId: 'analysis-second',
      analysisName: 'Second saved name',
    });
    const secondAnalysis = makeSavedAnalysis(second, 'Second saved name');
    secondAnalysis.id = 'analysis-second';
    mockReviewDatasets(first, second);
    vi.mocked(targetsApi.list).mockResolvedValue([first, second]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([
      firstAnalysis,
      secondAnalysis,
    ]);
    vi.mocked(targetsApi.getAnalysis).mockImplementation(async (_token, id) => {
      if (id === first.analysisId) return first;
      throw new Error('Analysis was not found.');
    });

    render(<App />);

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Open First saved name dashboard',
      }),
    );
    expect(
      await screen.findByText('First analysis persisted review.'),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByRole('combobox', { name: 'Active place' }), {
      target: { value: 'target-second' },
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Analysis was not found.',
    );
    expect(
      screen.getByRole('heading', { name: 'First saved name' }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText('First analysis persisted review.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Second analysis persisted review.'),
    ).not.toBeInTheDocument();
    expect(window.location.pathname).toBe('/analyses/analysis-first');
  });

  it('restores the active analysis URL when saved-place refresh fails after browser navigation', async () => {
    authState.signedIn = true;
    const active = makeTarget({
      id: 'target-refresh-active',
      name: 'Refresh entity',
      analysisId: 'analysis-refresh-active',
      analysisName: 'Refresh active analysis',
      reviews: [
        {
          id: 'refresh-review',
          reviewText: 'Existing workspace remains visible.',
          rating: 5,
          reviewerName: null,
          reviewedAt: null,
          reviewUrl: null,
        },
      ],
    });
    window.history.replaceState({}, '', '/analyses/analysis-refresh-active');
    mockReviewDatasets(active);
    vi.mocked(targetsApi.list)
      .mockResolvedValueOnce([active])
      .mockRejectedValueOnce(new Error('Saved analyses could not refresh.'));
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([
      makeSavedAnalysis(active, 'Refresh active analysis'),
    ]);
    vi.mocked(targetsApi.getAnalysis).mockResolvedValue(active);

    render(<App />);
    expect(
      await screen.findByText('Existing workspace remains visible.'),
    ).toBeInTheDocument();

    act(() => {
      window.history.pushState({}, '', '/analyses/unavailable-analysis');
      window.dispatchEvent(new Event('popstate'));
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Saved analyses could not refresh.',
    );
    expect(
      screen.getByRole('heading', { name: 'Refresh active analysis' }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText('Existing workspace remains visible.'),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/analyses/analysis-refresh-active');
  });

  it('ignores a slow saved-analysis response after a newer analysis is selected', async () => {
    authState.signedIn = true;
    window.history.replaceState({}, '', '/analyses/analysis-slow');
    const slow = makeTarget({
      id: 'target-slow',
      name: 'Slow entity',
      analysisId: 'analysis-slow',
      analysisName: 'Slow saved analysis',
      reviews: [
        {
          id: 'slow-review',
          reviewText: 'Stale analysis review.',
          rating: 1,
          reviewerName: null,
          reviewedAt: null,
          reviewUrl: null,
        },
      ],
    });
    const current = makeTarget({
      id: 'target-current',
      name: 'Current entity',
      analysisId: 'analysis-current',
      analysisName: 'Current saved analysis',
      reviews: [
        {
          id: 'current-review',
          reviewText: 'Current analysis review.',
          rating: 5,
          reviewerName: null,
          reviewedAt: null,
          reviewUrl: null,
        },
      ],
    });
    let resolveSlow: (target: AnalysisTarget) => void = () => {};
    const delayed = new Promise<AnalysisTarget>((resolve) => {
      resolveSlow = resolve;
    });
    mockReviewDatasets(slow, current);
    vi.mocked(targetsApi.list).mockResolvedValue([slow, current]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([
      { ...makeSavedAnalysis(slow), id: 'analysis-slow' },
      { ...makeSavedAnalysis(current), id: 'analysis-current' },
    ]);
    vi.mocked(targetsApi.getAnalysis).mockImplementation(async (_token, id) => {
      if (id === 'analysis-slow') return delayed;
      return current;
    });

    render(<App />);
    await waitFor(() => {
      expect(targetsApi.getAnalysis).toHaveBeenCalledWith(
        'test-token',
        'analysis-slow',
      );
    });

    act(() => {
      window.history.pushState({}, '', '/analyses/analysis-current');
      window.dispatchEvent(new Event('popstate'));
    });

    expect(
      await screen.findByText('Current analysis review.'),
    ).toBeInTheDocument();
    await act(async () => {
      resolveSlow(slow);
    });

    expect(
      screen.getByRole('heading', { name: 'Current saved analysis' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Stale analysis review.'),
    ).not.toBeInTheDocument();
    expect(window.location.pathname).toBe('/analyses/analysis-current');
  });

  it('updates the saved analysis name immediately after a successful rename', async () => {
    authState.signedIn = true;
    const target = makeTarget({ id: 'target-renamed' });
    const analysis = makeSavedAnalysis(target, 'Old display name');
    mockReviewDatasets(target);
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([analysis]);
    vi.mocked(targetsApi.renameAnalysis).mockResolvedValue({
      ...analysis,
      name: 'New display name',
    });

    render(<App />);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Rename Old display name' }),
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Analysis name' }), {
      target: { value: 'New display name' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));

    expect(
      await screen.findByRole('button', {
        name: 'Open New display name dashboard',
      }),
    ).toBeInTheDocument();
    expect(targetsApi.renameAnalysis).toHaveBeenCalledWith(
      'test-token',
      analysis.id,
      'New display name',
    );
  });

  it('adds a Save As copy to the collection immediately', async () => {
    authState.signedIn = true;
    const target = makeTarget({ id: 'target-source' });
    const source = makeSavedAnalysis(target, 'Source analysis');
    const copyTarget = makeTarget({ id: 'target-copy' });
    const copy = makeSavedAnalysis(copyTarget, 'Independent copy');
    mockReviewDatasets(target);
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([source]);
    vi.mocked(targetsApi.saveAsAnalysis).mockResolvedValue(copy);
    vi.mocked(targetsApi.getAnalysis).mockResolvedValue(copyTarget);

    render(<App />);

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Save As Source analysis',
      }),
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Copy name' }), {
      target: { value: 'Independent copy' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save copy' }));

    const openCopy = await screen.findByRole('button', {
      name: 'Open Independent copy dashboard',
    });
    expect(targetsApi.saveAsAnalysis).toHaveBeenCalledWith(
      'test-token',
      source.id,
      'Independent copy',
    );
    fireEvent.click(openCopy);
    await waitFor(() => {
      expect(targetsApi.getAnalysis).toHaveBeenCalledWith(
        'test-token',
        copy.id,
      );
    });
  });

  it('shows a Save As error and keeps the copy form available', async () => {
    authState.signedIn = true;
    const target = makeTarget({ id: 'target-copy-error' });
    const source = makeSavedAnalysis(target, 'Copy error source');
    mockReviewDatasets(target);
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([source]);
    vi.mocked(targetsApi.saveAsAnalysis).mockRejectedValue(
      new Error('Save As was rejected.'),
    );

    render(<App />);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Save As Copy error source' }),
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Copy name' }), {
      target: { value: 'Error copy' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save copy' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Save As was rejected.',
    );
    expect(
      screen.getByRole('textbox', { name: 'Copy name' }),
    ).toBeInTheDocument();
  });

  it('can delete a newly created copy without removing the original', async () => {
    authState.signedIn = true;
    const target = makeTarget({ id: 'target-delete-source' });
    const source = makeSavedAnalysis(target, 'Source to keep');
    const copyTarget = makeTarget({ id: 'target-delete-copy' });
    const copy = makeSavedAnalysis(copyTarget, 'Copy to remove');
    mockReviewDatasets(target);
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([source]);
    vi.mocked(targetsApi.saveAsAnalysis).mockResolvedValue(copy);
    vi.mocked(targetsApi.remove).mockResolvedValue(undefined);
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(<App />);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Save As Source to keep' }),
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Copy name' }), {
      target: { value: 'Copy to remove' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save copy' }));
    await screen.findByRole('button', {
      name: 'Open Copy to remove dashboard',
    });

    fireEvent.click(
      screen.getByRole('button', { name: 'Delete Copy to remove' }),
    );

    await waitFor(() => {
      expect(targetsApi.remove).toHaveBeenCalledWith(
        'test-token',
        'target-delete-copy',
      );
    });
    expect(
      screen.getByRole('button', { name: 'Open Source to keep dashboard' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', {
        name: 'Open Copy to remove dashboard',
      }),
    ).not.toBeInTheDocument();
  });

  it('shows a rename failure and keeps the saved analysis unchanged', async () => {
    authState.signedIn = true;
    const target = makeTarget({ id: 'target-rename-failure' });
    const analysis = makeSavedAnalysis(target, 'Original name');
    mockReviewDatasets(target);
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([analysis]);
    vi.mocked(targetsApi.renameAnalysis).mockRejectedValue(
      new Error('Rename was rejected.'),
    );

    render(<App />);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Rename Original name' }),
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Analysis name' }), {
      target: { value: 'Attempted name' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Rename was rejected.',
    );
    expect(
      screen.getByRole('button', { name: 'Open Original name dashboard' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Open Attempted name dashboard' }),
    ).not.toBeInTheDocument();
  });

  it('switches review data and Q&A requests to the selected target', async () => {
    authState.signedIn = true;
    window.history.replaceState({}, '', '/targets/target-a');

    const targetA = makeTarget({
      id: 'target-a',
      name: 'Battery Store',
      ingestionStatus: 'succeeded',
      reviews: [
        {
          id: 'review-a',
          reviewText: 'Battery life lasts all day.',
          rating: 5,
          reviewerName: null,
          reviewedAt: null,
          reviewUrl: null,
        },
      ],
    });
    const targetB = makeTarget({
      id: 'target-b',
      name: 'Service Desk',
      ingestionStatus: 'succeeded',
      reviews: [
        {
          id: 'review-b',
          reviewText: 'Customer service needs improvement.',
          rating: 2,
          reviewerName: null,
          reviewedAt: null,
          reviewUrl: null,
        },
      ],
    });

    mockReviewDatasets(targetA, targetB);
    vi.mocked(targetsApi.list).mockResolvedValue([targetA, targetB]);
    vi.mocked(targetsApi.get).mockImplementation(async (_token, id) => {
      if (id === 'target-a') return targetA;
      if (id === 'target-b') return targetB;
      throw new Error('Place not found.');
    });
    vi.mocked(targetsApi.ask).mockResolvedValue(
      makeQaHistoryEntry('target-a', 'Customer service is mixed.').response,
    );

    render(<App />);

    expect(
      await screen.findByText('Battery life lasts all day.'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Battery Store' }),
    ).toBeInTheDocument();
    expect(screen.getByText('5.0')).toBeInTheDocument();

    fireEvent.change(screen.getByRole('combobox', { name: 'Active place' }), {
      target: { value: 'target-b' },
    });

    expect(
      await screen.findByText('Customer service needs improvement.'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Service Desk' }),
    ).toBeInTheDocument();
    expect(screen.getByText('2.0')).toBeInTheDocument();
    expect(
      screen.queryByText('Battery life lasts all day.'),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Active place' })).toHaveValue(
      'target-b',
    );
    expect(window.location.pathname).toBe('/targets/target-b');
    expect(targetsApi.get).toHaveBeenCalledWith('test-token', 'target-b');

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'How is the service?' }),
      ).toBeEnabled();
    });

    fireEvent.click(
      screen.getByRole('button', { name: 'How is the service?' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Ask ReviewLens' }));

    await waitFor(() => {
      expect(targetsApi.ask).toHaveBeenCalledWith(
        'test-token',
        'target-b',
        'How is the service?',
      );
    });
  });

  it('S2-019: ignores an outdated target response after a newer target loads', async () => {
    authState.signedIn = true;
    window.history.replaceState({}, '', '/targets/target-a');

    const targetA = makeTarget({
      id: 'target-a',
      name: 'Battery Store',
      ingestionStatus: 'succeeded',
      reviews: [
        {
          id: 'review-a',
          reviewText: 'Battery life lasts all day.',
          rating: 5,
          reviewerName: null,
          reviewedAt: null,
          reviewUrl: null,
        },
      ],
    });

    const targetB = makeTarget({
      id: 'target-b',
      name: 'Service Desk',
      ingestionStatus: 'succeeded',
      reviews: [
        {
          id: 'review-b',
          reviewText: 'Customer service needs improvement.',
          rating: 2,
          reviewerName: null,
          reviewedAt: null,
          reviewUrl: null,
        },
      ],
    });

    let resolveTargetA: (
      target: ReturnType<typeof makeTarget>,
    ) => void = () => {};
    const delayedTargetA = new Promise<ReturnType<typeof makeTarget>>(
      (resolve) => {
        resolveTargetA = resolve;
      },
    );

    mockReviewDatasets(targetA, targetB);
    vi.mocked(targetsApi.list).mockResolvedValue([targetA, targetB]);
    vi.mocked(targetsApi.get).mockImplementation(async (_token, id) => {
      if (id === 'target-a') return delayedTargetA;
      if (id === 'target-b') return targetB;
      throw new Error('Place not found.');
    });

    render(<App />);

    await waitFor(() => {
      expect(targetsApi.get).toHaveBeenCalledWith('test-token', 'target-a');
    });

    act(() => {
      window.history.pushState({}, '', '/targets/target-b');
      window.dispatchEvent(new Event('popstate'));
    });

    expect(
      await screen.findByText('Customer service needs improvement.'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Service Desk' }),
    ).toBeInTheDocument();

    await act(async () => {
      resolveTargetA(targetA);
    });

    expect(
      screen.queryByText('Battery life lasts all day.'),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText('Customer service needs improvement.'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Service Desk' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Active place' })).toHaveValue(
      'target-b',
    );
    expect(window.location.pathname).toBe('/targets/target-b');
  });

  it('S2-019: reports a saved-place refresh failure after browser navigation', async () => {
    authState.signedIn = true;

    vi.mocked(targetsApi.list)
      .mockResolvedValueOnce([makeTarget()])
      .mockRejectedValueOnce(new Error('Unable to refresh saved places.'));
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([
      makeSavedAnalysis(makeTarget()),
    ]);

    render(<App />);

    expect(
      await screen.findByRole('button', {
        name: 'Open Joe’s Pizza dashboard',
      }),
    ).toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new Event('popstate'));
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Unable to refresh saved places.',
    );
    expect(targetsApi.list).toHaveBeenCalledTimes(2);
  });

  it('S2-019: does not display an old Q&A answer after switching targets', async () => {
    authState.signedIn = true;
    window.history.replaceState({}, '', '/targets/target-a');

    const targetA = makeTarget({
      id: 'target-a',
      name: 'Battery Store',
      ingestionStatus: 'succeeded',
      reviews: [
        {
          id: 'review-a',
          reviewText: 'Battery life lasts all day.',
          rating: 5,
          reviewerName: null,
          reviewedAt: null,
          reviewUrl: null,
        },
      ],
    });

    const targetB = makeTarget({
      id: 'target-b',
      name: 'Service Desk',
      ingestionStatus: 'succeeded',
      reviews: [
        {
          id: 'review-b',
          reviewText: 'Customer service needs improvement.',
          rating: 2,
          reviewerName: null,
          reviewedAt: null,
          reviewUrl: null,
        },
      ],
    });

    const answerA = makeQaHistoryEntry(
      'target-a',
      'Battery Store answer only.',
    );
    const answerB = makeQaHistoryEntry('target-b', 'Service Desk answer only.');
    answerA.response.evidence = [
      {
        id: 'review-a',
        analysisTargetId: targetA.id,
        text: 'Battery life lasts all day.',
        rating: 5,
        reviewedAt: null,
      },
    ];
    answerB.response.evidence = [
      {
        id: 'review-b',
        analysisTargetId: targetB.id,
        text: 'Customer service needs improvement.',
        rating: 2,
        reviewedAt: null,
      },
    ];

    let resolveOldAnswer: (
      answer: QaHistoryEntry['response'],
    ) => void = () => {};
    const delayedOldAnswer = new Promise<QaHistoryEntry['response']>(
      (resolve) => {
        resolveOldAnswer = resolve;
      },
    );

    mockReviewDatasets(targetA, targetB);
    vi.mocked(targetsApi.list).mockResolvedValue([targetA, targetB]);
    vi.mocked(targetsApi.get).mockImplementation(async (_token, id) => {
      if (id === 'target-a') return targetA;
      if (id === 'target-b') return targetB;
      throw new Error('Place not found.');
    });

    vi.mocked(targetsApi.ask).mockImplementation(async (_token, id) => {
      if (id === 'target-a') return delayedOldAnswer;
      if (id === 'target-b') return answerB.response;
      throw new Error('Unexpected target.');
    });

    vi.mocked(targetsApi.listQaHistory).mockImplementation(
      async (_token, id) => {
        const askedTargetB = vi
          .mocked(targetsApi.ask)
          .mock.calls.some(([, targetId]) => targetId === 'target-b');

        if (id === 'target-b' && askedTargetB) {
          return [answerB];
        }

        return [];
      },
    );

    render(<App />);

    expect(
      await screen.findByText('Battery life lasts all day.'),
    ).toBeInTheDocument();

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'How is the service?' }),
      ).toBeEnabled();
    });

    fireEvent.click(
      screen.getByRole('button', { name: 'How is the service?' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Ask ReviewLens' }));

    await waitFor(() => {
      expect(targetsApi.ask).toHaveBeenCalledWith(
        'test-token',
        'target-a',
        'How is the service?',
      );
    });

    fireEvent.change(screen.getByRole('combobox', { name: 'Active place' }), {
      target: { value: 'target-b' },
    });

    expect(
      await screen.findByText('Customer service needs improvement.'),
    ).toBeInTheDocument();

    expect(
      screen.queryByText('Battery life lasts all day.'),
    ).not.toBeInTheDocument();

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'How is the service?' }),
      ).toBeEnabled();
    });

    fireEvent.click(
      screen.getByRole('button', { name: 'How is the service?' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Ask ReviewLens' }));

    expect(
      await screen.findByText('Service Desk answer only.'),
    ).toBeInTheDocument();

    await act(async () => {
      resolveOldAnswer(answerA.response);
    });

    expect(
      screen.queryByText('Battery Store answer only.'),
    ).not.toBeInTheDocument();
    expect(screen.getByText('Service Desk answer only.')).toBeInTheDocument();
    expect(
      screen.getByRole('region', { name: 'Supporting Evidence' }),
    ).toHaveTextContent('Customer service needs improvement.');
    expect(
      screen.getByRole('region', { name: 'Supporting Evidence' }),
    ).not.toHaveTextContent('Battery life');
    expect(
      screen.getByRole('heading', { name: 'Service Desk' }),
    ).toBeInTheDocument();
    expect(targetsApi.ask).toHaveBeenCalledWith(
      'test-token',
      'target-b',
      'How is the service?',
    );
  });

  it('S3-008: clears only the active target history and preserves imported reviews', async () => {
    authState.signedIn = true;

    window.history.replaceState({}, '', '/targets/target-clear');

    const target = makeTarget({
      id: 'target-clear',
      name: 'Coffee Shop',
      ingestionStatus: 'succeeded',
      reviewCount: 1,
      reviews: [
        {
          id: 'preserved-review',
          reviewText: 'Excellent coffee and service.',
          rating: 5,
          reviewerName: 'Reviewer',
          reviewedAt: null,
          reviewUrl: null,
        },
      ],
    });

    mockReviewDatasets(target);
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.get).mockResolvedValue(target);

    vi.mocked(targetsApi.listQaHistory).mockResolvedValue([
      makeQaHistoryEntry(target.id, 'Customers appreciate the coffee.'),
    ]);

    vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(<App />);

    expect(
      await screen.findByText('Customers appreciate the coffee.'),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Clear History' }));

    expect(
      await screen.findByText('No saved questions yet.'),
    ).toBeInTheDocument();

    expect(targetsApi.clearQaHistory).toHaveBeenCalledExactlyOnceWith(
      'test-token',
      'target-clear',
    );

    expect(
      await screen.findByText('Excellent coffee and service.'),
    ).toBeInTheDocument();

    expect(
      screen.getByRole('heading', { name: 'Coffee Shop' }),
    ).toBeInTheDocument();

    expect(
      screen.queryByText('Customers appreciate the coffee.'),
    ).not.toBeInTheDocument();

    expect(targetsApi.remove).not.toHaveBeenCalled();
    expect(targetsApi.ingest).not.toHaveBeenCalled();

    expect(window.location.pathname).toBe('/targets/target-clear');
  });

  it('shows the sign-in action when signed out', () => {
    render(<App />);
    expect(
      screen.getByRole('button', { name: /sign in/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/understand your reviews/i)).toBeInTheDocument();
  });

  it.each([
    ['succeeded', 'Imported'],
    ['failed', 'Import failed'],
  ])(
    'uses persisted reviews for Q&A when the last import %s',
    async (ingestionStatus, importLabel) => {
      authState.signedIn = true;
      window.history.replaceState({}, '', '/targets/active-1');
      const target = makeTarget({
        id: 'active-1',
        ingestionStatus,
        rejectedCount: 3,
        reviews: [
          {
            id: 'r1',
            reviewText: 'Great food',
            rating: 5,
            reviewerName: 'Sam',
            reviewedAt: null,
            reviewUrl: null,
          },
          {
            id: 'r2',
            reviewText: 'Long wait',
            rating: 4,
            reviewerName: 'Alex',
            reviewedAt: null,
            reviewUrl: null,
          },
        ],
      });
      mockReviewDatasets(target);
      vi.mocked(targetsApi.list).mockResolvedValue([target]);
      vi.mocked(targetsApi.get).mockResolvedValue(target);
      vi.mocked(targetsApi.ask).mockResolvedValue(
        makeQaHistoryEntry('target-a', 'Customers like the food.').response,
      );

      vi.mocked(targetsApi.listQaHistory)
        .mockResolvedValueOnce([])
        .mockResolvedValue([
          makeQaHistoryEntry('active-1', 'Customers like the food.'),
        ]);

      render(<App />);

      expect(
        await screen.findByRole('heading', { name: 'Customer Reviews' }),
      ).toBeInTheDocument();
      expect(screen.getByText('4.5')).toBeInTheDocument();
      expect(screen.getByText('2')).toBeInTheDocument();
      expect(screen.getByText('3')).toBeInTheDocument();
      expect(screen.getAllByText(importLabel).length).toBeGreaterThan(0);
      expect(await screen.findByText('Great food')).toBeInTheDocument();

      await waitFor(() => {
        expect(
          screen.getByRole('button', { name: 'How is the service?' }),
        ).toBeEnabled();
      });

      fireEvent.click(
        screen.getByRole('button', { name: 'How is the service?' }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Ask ReviewLens' }));

      await waitFor(() => {
        expect(targetsApi.ask).toHaveBeenCalledWith(
          'test-token',
          'active-1',
          'How is the service?',
        );
      });
      expect(
        await screen.findByText('Customers like the food.'),
      ).toBeInTheDocument();
    },
  );

  it.each([undefined, 'failed', 'processing', 'succeeded'])(
    'withholds Q&A for an empty dataset regardless of ingestion status (%s)',
    async (ingestionStatus) => {
      authState.signedIn = true;
      window.history.replaceState({}, '', '/targets/target-1');
      const target = makeTarget({ ingestionStatus });
      mockReviewDatasets(target);
      vi.mocked(targetsApi.list).mockResolvedValue([target]);
      vi.mocked(targetsApi.get).mockResolvedValue(target);

      render(<App />);

      const emptyState = await screen.findByRole('region', {
        name: 'ReviewLens unavailable',
      });
      expect(emptyState).toHaveTextContent(/No reviews have been ingested/);
      expect(emptyState).toHaveTextContent(/complete ingestion before asking/);
      expect(screen.queryByLabelText(/your question/i)).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Ask ReviewLens' }),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Import reviews' }),
      ).toBeEnabled();
      expect(targetsApi.ask).not.toHaveBeenCalled();
    },
  );

  it('shows saved places after loading and opens the selected place', async () => {
    authState.signedIn = true;
    const target = makeTarget();
    mockReviewDatasets(target);
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([
      makeSavedAnalysis(target),
    ]);
    vi.mocked(targetsApi.getAnalysis).mockResolvedValue({
      ...target,
      analysisId: 'analysis-target-1',
      analysisName: 'Joe’s Pizza',
    });

    render(<App />);

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Open Joe’s Pizza dashboard',
      }),
    );

    expect(
      await screen.findByRole('heading', { name: 'Joe’s Pizza' }),
    ).toBeInTheDocument();
    expect(targetsApi.getAnalysis).toHaveBeenCalledWith(
      'test-token',
      'analysis-target-1',
    );
  });

  it('shows a useful empty state when there are no saved places', async () => {
    authState.signedIn = true;
    vi.mocked(targetsApi.list).mockResolvedValue([]);

    render(<App />);

    expect(
      await screen.findByText('Your collection starts here'),
    ).toBeInTheDocument();
  });

  it('displays an error when loading the saved places fails', async () => {
    authState.signedIn = true;
    vi.mocked(targetsApi.list).mockRejectedValue(
      new Error('Places are unavailable.'),
    );

    render(<App />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Places are unavailable.',
    );
  });

  it('displays an error when a linked place cannot be opened', async () => {
    authState.signedIn = true;
    window.history.replaceState({}, '', '/targets/missing');
    vi.mocked(targetsApi.list).mockResolvedValue([]);
    vi.mocked(targetsApi.get).mockRejectedValue(new Error('Place not found.'));

    render(<App />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Place not found.',
    );
  });

  it('validates required place source before saving', async () => {
    authState.signedIn = true;
    vi.mocked(targetsApi.list).mockResolvedValue([]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '+ Add place' }));
    fireEvent.change(screen.getByLabelText('Google Maps source URL'), {
      target: { value: '   ' },
    });
    fireEvent.submit(
      screen.getByRole('button', { name: 'Save place' }).closest('form')!,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Enter a Google Maps reference.',
    );
    expect(targetsApi.create).not.toHaveBeenCalled();
  });

  it('rejects a malformed source URL before creating a target', async () => {
    authState.signedIn = true;
    vi.mocked(targetsApi.list).mockResolvedValue([]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '+ Add place' }));
    fireEvent.change(screen.getByLabelText('Google Maps source URL'), {
      target: { value: 'not a URL' },
    });
    fireEvent.submit(
      screen.getByRole('button', { name: 'Save place' }).closest('form')!,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Enter a valid Google Maps URL.',
    );
    expect(targetsApi.create).not.toHaveBeenCalled();
  });

  it('rejects a whitespace-only analysis name instead of silently defaulting', async () => {
    authState.signedIn = true;
    vi.mocked(targetsApi.list).mockResolvedValue([]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '+ Add place' }));
    fireEvent.change(screen.getByLabelText('Analysis name'), {
      target: { value: '   ' },
    });
    fireEvent.change(screen.getByLabelText('Google Maps source URL'), {
      target: { value: 'https://www.google.com/maps/place/Example' },
    });
    fireEvent.submit(
      screen.getByRole('button', { name: 'Save place' }).closest('form')!,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Analysis name cannot be empty.',
    );
    expect(targetsApi.create).not.toHaveBeenCalled();
  });

  it('suggests a display name from the source when the user leaves it blank', async () => {
    authState.signedIn = true;
    vi.mocked(targetsApi.list).mockResolvedValue([]);
    const target = makeTarget({
      id: 'coffee-target',
      name: 'Blue Bottle Coffee',
    });
    vi.mocked(targetsApi.create).mockResolvedValue({
      target,
      analysis: {
        id: 'coffee-analysis',
        name: 'Blue Bottle Coffee',
        sourceReference: 'https://www.google.com/maps/place/Blue+Bottle+Coffee',
        analysisTargetId: target.id,
      },
    });
    vi.mocked(targetsApi.getAnalysis).mockResolvedValue({
      ...target,
      analysisId: 'coffee-analysis',
      analysisName: 'Blue Bottle Coffee',
    });

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '+ Add place' }));
    fireEvent.change(screen.getByLabelText('Google Maps source URL'), {
      target: {
        value: 'https://www.google.com/maps/place/Blue+Bottle+Coffee',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save place' }));

    await screen.findByRole('heading', { name: 'Blue Bottle Coffee' });
    expect(targetsApi.create).toHaveBeenCalledWith('test-token', {
      name: 'Blue Bottle Coffee',
      entityName: 'Blue Bottle Coffee',
      platform: 'google_maps',
      sourceReference: 'https://www.google.com/maps/place/Blue+Bottle+Coffee',
    });
  });

  it('saves a place, opens its dashboard, and reports success', async () => {
    authState.signedIn = true;
    const target = makeTarget({ id: 'new-place' });
    vi.mocked(targetsApi.list).mockResolvedValue([]);
    vi.mocked(targetsApi.create).mockResolvedValue({
      target,
      analysis: {
        id: 'saved-analysis-1',
        name: 'Joe’s Pizza',
        sourceReference: target.sourceReference,
        analysisTargetId: target.id,
      },
    });
    vi.mocked(targetsApi.getAnalysis).mockResolvedValue({
      ...target,
      analysisId: 'saved-analysis-1',
      analysisName: 'Joe’s Pizza',
    });

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '+ Add place' }));
    fireEvent.change(screen.getByLabelText('Analysis name'), {
      target: { value: '  Joe’s Pizza  ' },
    });
    fireEvent.change(screen.getByLabelText('Google Maps source URL'), {
      target: { value: '  https://maps.google.com/example  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save place' }));

    expect(
      await screen.findByRole('heading', { name: 'Joe’s Pizza' }),
    ).toBeInTheDocument();
    expect(targetsApi.create).toHaveBeenCalledWith('test-token', {
      name: 'Joe’s Pizza',
      entityName: 'Google Maps place',
      platform: 'google_maps',
      sourceReference: 'https://maps.google.com/example',
    });
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Place saved successfully.',
    );
  });

  it('shows the save error and keeps the form available when saving fails', async () => {
    authState.signedIn = true;
    vi.mocked(targetsApi.list).mockResolvedValue([]);
    vi.mocked(targetsApi.create).mockRejectedValue(
      new Error('Could not save this place.'),
    );

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '+ Add place' }));
    fireEvent.change(screen.getByLabelText('Analysis name'), {
      target: { value: 'Joe’s Pizza' },
    });
    fireEvent.change(screen.getByLabelText('Google Maps source URL'), {
      target: { value: 'https://maps.google.com/example' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save place' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not save this place.',
    );
    expect(screen.getByRole('button', { name: 'Save place' })).toBeEnabled();
  });

  it('refreshes the selected place after successful review ingestion', async () => {
    authState.signedIn = true;
    window.history.replaceState({}, '', '/targets/target-1');
    const beforeImport = makeTarget({ ingestionStatus: 'not-started' });
    const afterImport = makeTarget({
      ingestionStatus: 'succeeded',
      reviews: [
        {
          id: 'review-1',
          reviewText: 'Excellent pizza.',
          rating: 5,
          reviewerName: 'Sam',
          reviewedAt: null,
          reviewUrl: null,
        },
      ],
    });
    vi.mocked(targetsApi.listReviews)
      .mockResolvedValueOnce({ reviews: [], reviewCount: 0 })
      .mockResolvedValue({ reviews: afterImport.reviews, reviewCount: 1 });
    vi.mocked(targetsApi.list).mockResolvedValue([beforeImport]);
    vi.mocked(targetsApi.get)
      .mockResolvedValueOnce(beforeImport)
      .mockResolvedValueOnce(afterImport);
    vi.mocked(targetsApi.ingest).mockResolvedValue({
      attempt: { status: 'succeeded', errorMessage: null, rejectedCount: 0 },
    });

    render(<App />);
    expect(
      await screen.findByRole('region', { name: 'ReviewLens unavailable' }),
    ).toBeInTheDocument();
    await screen.findByText('No reviews imported yet');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Import reviews' }),
    );

    expect(await screen.findByText('Excellent pizza.')).toBeInTheDocument();
    expect(
      await screen.findByText('Review ingestion completed successfully.'),
    ).toBeInTheDocument();
    expect(targetsApi.ingest).toHaveBeenCalledWith('test-token', 'target-1');
    expect(targetsApi.get).toHaveBeenCalledTimes(2);
    expect(
      screen.queryByRole('region', { name: 'ReviewLens unavailable' }),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText(/your question/i)).toBeEnabled();
  });

  it('explains when another import finds no additional reviews', async () => {
    authState.signedIn = true;
    window.history.replaceState({}, '', '/targets/target-1');
    const current = makeTarget({ ingestionStatus: 'succeeded' });
    vi.mocked(targetsApi.list).mockResolvedValue([current]);
    vi.mocked(targetsApi.get).mockResolvedValue(current);
    vi.mocked(targetsApi.ingest).mockResolvedValue({
      attempt: {
        status: 'succeeded',
        errorMessage: null,
        rejectedCount: 0,
        savedCount: 0,
      },
    });

    render(<App />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Import reviews' }),
    );
    expect(
      await screen.findByText(
        'No additional reviews were available to import.',
      ),
    ).toBeInTheDocument();
  });

  it('S3-009/010: shows the accumulated review count after a refresh', async () => {
    authState.signedIn = true;
    window.history.replaceState({}, '', '/targets/target-1');
    const review = {
      id: 'persisted',
      reviewText: 'Still saved after a refresh.',
      rating: 4,
      reviewerName: null,
      reviewedAt: null,
      reviewUrl: null,
    };
    const before = makeTarget({
      reviews: [review],
      ingestionStatus: 'succeeded',
    });
    const after = makeTarget({
      reviews: [
        review,
        { ...review, id: 'new', reviewText: 'Newly imported review.' },
      ],
      ingestionStatus: 'succeeded',
    });
    vi.mocked(targetsApi.listReviews)
      .mockResolvedValueOnce({ reviews: before.reviews, reviewCount: 1 })
      .mockResolvedValue({ reviews: after.reviews, reviewCount: 2 });
    vi.mocked(targetsApi.list).mockResolvedValue([before]);
    vi.mocked(targetsApi.get)
      .mockResolvedValueOnce(before)
      .mockResolvedValueOnce(after);
    vi.mocked(targetsApi.ingest).mockResolvedValue({
      attempt: {
        status: 'succeeded',
        errorMessage: null,
        rejectedCount: 0,
        savedCount: 1,
      },
      updatedCount: 1,
      dataset: { reviewCount: 2, averageRating: 4 },
    });
    render(<App />);
    await screen.findByText('Still saved after a refresh.');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Import reviews' }),
    );
    expect(
      await screen.findByText('Newly imported review.'),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(
        'Reviews refreshed: 1 new, 1 updated. 2 total saved reviews.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Still saved after a refresh.'),
    ).toBeInTheDocument();
  });

  it('shows an error when review ingestion fails', async () => {
    authState.signedIn = true;
    window.history.replaceState({}, '', '/targets/target-1');
    vi.mocked(targetsApi.list).mockResolvedValue([makeTarget()]);
    vi.mocked(targetsApi.get).mockResolvedValue(makeTarget());
    vi.mocked(targetsApi.ingest).mockRejectedValue(
      new Error('Review provider unavailable.'),
    );

    render(<App />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Import reviews' }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Review provider unavailable.',
    );
    expect(
      screen.getByRole('button', { name: 'Import reviews' }),
    ).toBeEnabled();
    expect(
      screen.getByRole('region', { name: 'ReviewLens unavailable' }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/your question/i)).not.toBeInTheDocument();
    expect(targetsApi.ask).not.toHaveBeenCalled();
  });

  it('uses the refresh fallback when ingestion and refresh reject non-Errors', async () => {
    authState.signedIn = true;
    window.history.replaceState({}, '', '/targets/target-1');
    const target = makeTarget();
    mockReviewDatasets(target);
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.get)
      .mockResolvedValueOnce(target)
      .mockRejectedValueOnce('Refresh failed.');
    vi.mocked(targetsApi.ingest).mockRejectedValue(
      new Error('Review provider unavailable.'),
    );

    render(<App />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Import reviews' }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Review provider unavailable. Unable to refresh this place.',
    );
    expect(
      screen.getByRole('button', { name: 'Import reviews' }),
    ).toBeEnabled();
  });

  it('removes a saved place from the collection after successful deletion', async () => {
    authState.signedIn = true;
    const target = makeTarget();
    mockReviewDatasets(target);
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([
      makeSavedAnalysis(target),
    ]);
    vi.mocked(targetsApi.remove).mockResolvedValue(undefined);
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(<App />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Delete Joe’s Pizza' }),
    );

    await waitFor(() => {
      expect(targetsApi.remove).toHaveBeenCalledWith('test-token', 'target-1');
    });
    expect(
      await screen.findByText('Your collection starts here'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('"Joe’s Pizza" and its reviews were deleted.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Open Joe’s Pizza dashboard' }),
    ).not.toBeInTheDocument();
  });

  it('requires confirmation before deleting a saved place', async () => {
    authState.signedIn = true;
    const target = makeTarget();
    mockReviewDatasets(target);
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([
      makeSavedAnalysis(target),
    ]);
    vi.spyOn(window, 'confirm').mockReturnValue(false);

    render(<App />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Delete Joe’s Pizza' }),
    );

    expect(window.confirm).toHaveBeenCalledWith(
      expect.stringContaining('Permanently delete'),
    );
    expect(targetsApi.remove).not.toHaveBeenCalled();
    expect(
      screen.getByRole('button', { name: 'Open Joe’s Pizza dashboard' }),
    ).toBeInTheDocument();
  });

  it('deletes the active place and returns to the saved places page', async () => {
    authState.signedIn = true;
    window.history.replaceState({}, '', '/targets/target-1');
    vi.mocked(targetsApi.list).mockResolvedValue([makeTarget()]);
    vi.mocked(targetsApi.get).mockResolvedValue(makeTarget());
    vi.mocked(targetsApi.remove).mockResolvedValue(undefined);
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(<App />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Delete place' }),
    );

    expect(
      await screen.findByText('Your collection starts here'),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/');
    expect(targetsApi.remove).toHaveBeenCalledWith('test-token', 'target-1');
    expect(
      screen.queryByRole('heading', { name: 'Joe’s Pizza' }),
    ).not.toBeInTheDocument();
  });

  it('keeps a saved place if server-side deletion fails', async () => {
    authState.signedIn = true;
    const target = makeTarget();
    mockReviewDatasets(target);
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([
      makeSavedAnalysis(target),
    ]);
    vi.mocked(targetsApi.remove).mockRejectedValue(
      new Error('Database unavailable.'),
    );
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(<App />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Delete Joe’s Pizza' }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Database unavailable.',
    );
    expect(
      screen.getByRole('button', { name: 'Open Joe’s Pizza dashboard' }),
    ).toBeInTheDocument();
  });

  it('disables the dashboard delete action during a pending request', async () => {
    authState.signedIn = true;
    window.history.replaceState({}, '', '/targets/target-1');
    vi.mocked(targetsApi.list).mockResolvedValue([makeTarget()]);
    vi.mocked(targetsApi.get).mockResolvedValue(makeTarget());
    let finishDeletion: () => void = () => {};
    vi.mocked(targetsApi.remove).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishDeletion = resolve;
        }),
    );
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(<App />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Delete place' }),
    );

    expect(
      await screen.findByRole('button', { name: 'Deleting…' }),
    ).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Import reviews' }),
    ).toBeDisabled();

    await act(async () => {
      finishDeletion();
    });
    expect(
      await screen.findByText('Your collection starts here'),
    ).toBeInTheDocument();
  });

  it('uses a readable fallback when deletion rejects with a non-Error', async () => {
    authState.signedIn = true;
    const target = makeTarget();
    mockReviewDatasets(target);
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([
      makeSavedAnalysis(target),
    ]);
    vi.mocked(targetsApi.remove).mockRejectedValue('Database disconnected');
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(<App />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Delete Joe’s Pizza' }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not delete this place.',
    );
    expect(
      screen.getByRole('button', { name: 'Open Joe’s Pizza dashboard' }),
    ).toBeInTheDocument();
  });
});
