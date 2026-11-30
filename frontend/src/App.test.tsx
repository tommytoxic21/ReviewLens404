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
import type { AnalysisTarget } from './targetsApi';

const authState = vi.hoisted(() => ({
  signedIn: false,
  getToken: async () => 'test-token',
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
    listSavedAnalyses: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    renameAnalysis: vi.fn(),
    saveAsAnalysis: vi.fn(),
    ingest: vi.fn(),
    remove: vi.fn(),
    ask: vi.fn(),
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

beforeEach(() => {
  vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  authState.signedIn = false;
  vi.clearAllMocks();
  vi.restoreAllMocks();
  window.history.replaceState({}, '', '/');
});

describe('App', () => {
  it('shows saved-analysis names in the collection and opens their target', async () => {
    authState.signedIn = true;
    const target = makeTarget({ id: 'target-saved' });
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([
      {
        id: 'analysis-saved',
        name: 'Quarterly customer sentiment',
        sourceReference: target.sourceReference,
        analysisTargetId: target.id,
      },
    ]);
    vi.mocked(targetsApi.get).mockResolvedValue(target);

    render(<App />);

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Open Quarterly customer sentiment dashboard',
      }),
    );

    expect(
      await screen.findByRole('heading', { name: 'Joe’s Pizza' }),
    ).toBeInTheDocument();
    expect(targetsApi.get).toHaveBeenCalledWith('test-token', 'target-saved');
  });

  it('updates the saved analysis name immediately after a successful rename', async () => {
    authState.signedIn = true;
    const target = makeTarget({ id: 'target-renamed' });
    const analysis = makeSavedAnalysis(target, 'Old display name');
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
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([source]);
    vi.mocked(targetsApi.saveAsAnalysis).mockResolvedValue(copy);
    vi.mocked(targetsApi.get).mockResolvedValue(copyTarget);

    render(<App />);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Save as Source analysis' }),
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
      expect(targetsApi.get).toHaveBeenCalledWith('test-token', 'target-copy');
    });
  });

  it('shows a Save As error and keeps the copy form available', async () => {
    authState.signedIn = true;
    const target = makeTarget({ id: 'target-copy-error' });
    const source = makeSavedAnalysis(target, 'Copy error source');
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([source]);
    vi.mocked(targetsApi.saveAsAnalysis).mockRejectedValue(
      new Error('Save As was rejected.'),
    );

    render(<App />);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Save as Copy error source' }),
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
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([source]);
    vi.mocked(targetsApi.saveAsAnalysis).mockResolvedValue(copy);
    vi.mocked(targetsApi.remove).mockResolvedValue(undefined);
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(<App />);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Save as Source to keep' }),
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

    vi.mocked(targetsApi.list).mockResolvedValue([targetA, targetB]);
    vi.mocked(targetsApi.get).mockImplementation(async (_token, id) => {
      if (id === 'target-a') return targetA;
      if (id === 'target-b') return targetB;
      throw new Error('Place not found.');
    });
    vi.mocked(targetsApi.ask).mockResolvedValue('Customer service is mixed.');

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

    let resolveOldAnswer: (answer: string) => void = () => {};
    const delayedOldAnswer = new Promise<string>((resolve) => {
      resolveOldAnswer = resolve;
    });

    vi.mocked(targetsApi.list).mockResolvedValue([targetA, targetB]);
    vi.mocked(targetsApi.get).mockImplementation(async (_token, id) => {
      if (id === 'target-a') return targetA;
      if (id === 'target-b') return targetB;
      throw new Error('Place not found.');
    });

    vi.mocked(targetsApi.ask).mockImplementation(async (_token, id) => {
      if (id === 'target-a') return delayedOldAnswer;
      if (id === 'target-b') return 'Service Desk answer only.';
      throw new Error('Unexpected target.');
    });

    render(<App />);

    expect(
      await screen.findByText('Battery life lasts all day.'),
    ).toBeInTheDocument();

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

    fireEvent.click(
      screen.getByRole('button', { name: 'How is the service?' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Ask ReviewLens' }));

    expect(
      await screen.findByText('Service Desk answer only.'),
    ).toBeInTheDocument();

    await act(async () => {
      resolveOldAnswer('Battery Store answer only.');
    });

    expect(
      screen.queryByText('Battery Store answer only.'),
    ).not.toBeInTheDocument();
    expect(screen.getByText('Service Desk answer only.')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Service Desk' }),
    ).toBeInTheDocument();
    expect(targetsApi.ask).toHaveBeenCalledWith(
      'test-token',
      'target-b',
      'How is the service?',
    );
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
      vi.mocked(targetsApi.list).mockResolvedValue([target]);
      vi.mocked(targetsApi.get).mockResolvedValue(target);
      vi.mocked(targetsApi.ask).mockResolvedValue('Customers like the food.');

      render(<App />);

      expect(
        await screen.findByRole('heading', { name: 'Customer Reviews' }),
      ).toBeInTheDocument();
      expect(screen.getByText('4.5')).toBeInTheDocument();
      expect(screen.getByText('2')).toBeInTheDocument();
      expect(screen.getByText('3')).toBeInTheDocument();
      expect(screen.getAllByText(importLabel).length).toBeGreaterThan(0);
      expect(screen.getByText('Great food')).toBeInTheDocument();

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
    vi.mocked(targetsApi.list).mockResolvedValue([target]);
    vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([
      makeSavedAnalysis(target),
    ]);
    vi.mocked(targetsApi.get).mockResolvedValue(target);

    render(<App />);

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Open Joe’s Pizza dashboard',
      }),
    );

    expect(
      await screen.findByRole('heading', { name: 'Joe’s Pizza' }),
    ).toBeInTheDocument();
    expect(targetsApi.get).toHaveBeenCalledWith('test-token', 'target-1');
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
    vi.mocked(targetsApi.get).mockResolvedValue(target);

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
    vi.mocked(targetsApi.get).mockResolvedValue(target);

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
