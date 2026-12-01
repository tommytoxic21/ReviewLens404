import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import SavedPlaces from './SavedPlaces';
import type { SavedAnalysis } from '../targetsApi';

afterEach(() => cleanup());

const analyses: SavedAnalysis[] = [
  {
    id: 'joe',
    name: "Joe's Pizza",
    sourceReference: 'https://www.google.com/maps/place/joes-pizza',
    analysisTargetId: 'target-joe',
  },
  {
    id: 'cafe',
    name: 'Riverside Café',
    sourceReference: 'https://maps.google.com/?q=riverside',
    analysisTargetId: 'target-cafe',
  },
];

describe('SavedPlaces', () => {
  it('shows each saved place and the total count', () => {
    render(
      <SavedPlaces
        analyses={analyses}
        onOpen={vi.fn()}
        onAdd={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn().mockResolvedValue(true)}
        onSaveAs={vi.fn().mockResolvedValue(true)}
      />,
    );
    expect(screen.getByText('2 analyses saved')).toBeInTheDocument();
    expect(screen.getByText("Joe's Pizza")).toBeInTheDocument();
    expect(screen.getByText('Riverside Café')).toBeInTheDocument();
    expect(screen.getAllByText('Google Maps')).toHaveLength(2);
  });

  it('filters places by name and allows clearing a search with no results', () => {
    render(
      <SavedPlaces
        analyses={analyses}
        onOpen={vi.fn()}
        onAdd={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn().mockResolvedValue(true)}
        onSaveAs={vi.fn().mockResolvedValue(true)}
      />,
    );
    fireEvent.change(
      screen.getByRole('searchbox', { name: 'Search saved places' }),
      {
        target: { value: 'riverside' },
      },
    );
    expect(screen.getByText('Riverside Café')).toBeInTheDocument();
    expect(screen.queryByText("Joe's Pizza")).not.toBeInTheDocument();
    fireEvent.change(
      screen.getByRole('searchbox', { name: 'Search saved places' }),
      {
        target: { value: 'not-a-place' },
      },
    );
    expect(screen.getByText('No matching places')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(screen.getByText("Joe's Pizza")).toBeInTheDocument();
  });

  it('opens the exact selected saved analysis', () => {
    const onOpen = vi.fn();
    render(
      <SavedPlaces
        analyses={analyses}
        onOpen={onOpen}
        onAdd={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn().mockResolvedValue(true)}
        onSaveAs={vi.fn().mockResolvedValue(true)}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: "Open Joe's Pizza dashboard" }),
    );
    expect(onOpen).toHaveBeenCalledOnce();
    expect(onOpen).toHaveBeenCalledWith('joe');
  });

  it('switches between card and list layouts', () => {
    render(
      <SavedPlaces
        analyses={analyses}
        onOpen={vi.fn()}
        onAdd={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn().mockResolvedValue(true)}
        onSaveAs={vi.fn().mockResolvedValue(true)}
      />,
    );
    expect(screen.getByRole('button', { name: 'Card view' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: 'List view' }));
    expect(screen.getByRole('button', { name: 'List view' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Card view' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('shows the add-place action for an empty collection', () => {
    const onAdd = vi.fn();
    render(
      <SavedPlaces
        analyses={[]}
        onOpen={vi.fn()}
        onAdd={onAdd}
        onDelete={vi.fn()}
        onRename={vi.fn().mockResolvedValue(true)}
        onSaveAs={vi.fn().mockResolvedValue(true)}
      />,
    );
    expect(screen.getByText('Your collection starts here')).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: /add your first place/i }),
    );
    expect(onAdd).toHaveBeenCalledOnce();
  });

  it('deletes only the selected place without opening its dashboard', () => {
    const onDelete = vi.fn();
    const onOpen = vi.fn();
    render(
      <SavedPlaces
        analyses={analyses}
        onOpen={onOpen}
        onAdd={vi.fn()}
        onDelete={onDelete}
        onRename={vi.fn().mockResolvedValue(true)}
        onSaveAs={vi.fn().mockResolvedValue(true)}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: "Delete Joe's Pizza" }));
    expect(onDelete).toHaveBeenCalledExactlyOnceWith(analyses[0]);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('exports the selected place as CSV or Markdown', async () => {
    const onLoadAnalysisWorkspace = vi.fn().mockResolvedValue({
      id: 'target-joe',
      name: "Joe's Pizza - Main Street",
      platform: 'google_maps',
      sourceReference: analyses[0].sourceReference,
      ingestionStatus: 'completed',
      ingestionError: null,
      rejectedCount: 2,
      reviewCount: 2,
      averageRating: 4.1,
      reviews: [
        {
          id: 'review-1',
          sourceReviewId: 'provider-review-1',
          reviewText: 'Food, "great"',
          rating: 4.5,
          reviewerName: 'Rae',
          reviewedAt: '2026-01-02',
          reviewUrl: 'https://maps.google.com/review/1',
        },
        {
          id: 'review-2',
          sourceReviewId: 'fingerprint:local-deduplication-key',
          reviewText: 'Okay',
          rating: 3,
          reviewerName: null,
          reviewedAt: null,
          createdAt: '2026-01-03',
          reviewUrl: null,
        },
      ],
    });
    const onLoadQaHistory = vi.fn().mockResolvedValue([
      {
        id: 'qa-1',
        analysisTargetId: 'target-joe',
        question: 'What do customers love?',
        response: {
          status: 'answered',
          answer: 'Customers praise the food.',
          reviewsUsed: 1,
          totalReviews: 2,
          evidence: [
            {
              id: 'review-1',
              rating: 4.5,
              text: 'Food, "great"',
              reviewedAt: '2026-01-02',
            },
          ],
        },
        createdAt: '2026-01-04T10:00:00.000Z',
      },
    ]);
    const createObjectURL = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:export');
    const revokeObjectURL = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined);
    const clickLink = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    render(
      <SavedPlaces
        analyses={analyses}
        onOpen={vi.fn()}
        onAdd={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn().mockResolvedValue(true)}
        onSaveAs={vi.fn().mockResolvedValue(true)}
        onLoadAnalysisWorkspace={onLoadAnalysisWorkspace}
        onLoadQaHistory={onLoadQaHistory}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: "Export Joe's Pizza" }));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(
      screen.getAllByRole('menuitem').map((item) => item.textContent),
    ).toEqual(['CSV', 'Markdown']);

    fireEvent.click(screen.getByRole('menuitem', { name: 'CSV' }));
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledOnce());
    expect(onLoadAnalysisWorkspace).toHaveBeenCalledExactlyOnceWith(
      analyses[0],
      'csv',
    );
    expect(onLoadQaHistory).not.toHaveBeenCalled();
    const csvBlob = createObjectURL.mock.calls[0][0];
    if (!(csvBlob instanceof Blob)) {
      throw new Error('Expected the CSV download to be a Blob');
    }
    expect(await csvBlob.text()).toBe(
      [
        '"Rating","Review text","Review date","Reviewer/display name","Source review identifier","Source URL"',
        '"4.5","Food, ""great""","2026-01-02","Rae","provider-review-1","https://maps.google.com/review/1"',
        '"3","Okay","","","",""',
      ].join('\r\n'),
    );
    expect(clickLink).toHaveBeenLastCalledWith();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:export');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: "Export Joe's Pizza" }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Markdown' }));
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(2));
    expect(onLoadAnalysisWorkspace).toHaveBeenCalledTimes(2);
    expect(onLoadAnalysisWorkspace).toHaveBeenLastCalledWith(
      analyses[0],
      'markdown',
    );
    expect(onLoadQaHistory).toHaveBeenCalledExactlyOnceWith(analyses[0]);
    const markdownBlob = createObjectURL.mock.calls[1][0];
    if (!(markdownBlob instanceof Blob)) {
      throw new Error('Expected the Markdown download to be a Blob');
    }
    const markdown = await markdownBlob.text();
    expect(markdown).toContain("# Joe's Pizza");
    expect(markdown).toContain('## Source information');
    expect(markdown).toContain("- Place: Joe's Pizza - Main Street");
    expect(markdown).toContain('- Platform: google_maps');
    expect(markdown).toContain(`- Source URL: ${analyses[0].sourceReference}`);
    expect(markdown).toContain('- Analysis ID: joe');
    expect(markdown).toContain('## Ingestion summary');
    expect(markdown).toContain('- Status: completed');
    expect(markdown).toContain('- Reviews: 2');
    expect(markdown).toContain('- Average rating: 4.1 / 5');
    expect(markdown).toContain('- Rejected reviews: 2');
    expect(markdown).toContain('## Q&A history');
    expect(markdown).toContain('### What do customers love?');
    expect(markdown).toContain('Customers praise the food.');
    expect(markdown).toContain('- Evidence reviews used: 1 of 2');
    expect(markdown).toContain(
      '- Review review-1 (4.5/5, 2026-01-02): Food, "great"',
    );
    expect(markdownBlob.type).toBe('text/markdown;charset=utf-8');
    expect(clickLink).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
  });

  it('reports when analysis export is unavailable', async () => {
    render(
      <SavedPlaces
        analyses={analyses}
        onOpen={vi.fn()}
        onAdd={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn().mockResolvedValue(true)}
        onSaveAs={vi.fn().mockResolvedValue(true)}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: "Export Joe's Pizza" }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Markdown' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Analysis export is unavailable.',
    );
  });

  it('reports analysis workspace loading failures', async () => {
    const onLoadAnalysisWorkspace = vi
      .fn()
      .mockRejectedValue(new Error('Workspace unavailable.'));
    render(
      <SavedPlaces
        analyses={analyses}
        onOpen={vi.fn()}
        onAdd={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn().mockResolvedValue(true)}
        onSaveAs={vi.fn().mockResolvedValue(true)}
        onLoadAnalysisWorkspace={onLoadAnalysisWorkspace}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: "Export Joe's Pizza" }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Markdown' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not export analysis: Workspace unavailable.',
    );
  });

  it('prevents further actions while a place is being deleted', () => {
    const onDelete = vi.fn();
    render(
      <SavedPlaces
        analyses={analyses}
        onOpen={vi.fn()}
        onAdd={vi.fn()}
        onDelete={onDelete}
        onRename={vi.fn().mockResolvedValue(true)}
        onSaveAs={vi.fn().mockResolvedValue(true)}
        deletingId="target-joe"
      />,
    );

    expect(
      screen.getByRole('button', { name: "Delete Joe's Pizza" }),
    ).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Delete Riverside Café' }),
    ).toBeDisabled();
    expect(
      screen.getByRole('button', { name: "Open Joe's Pizza dashboard" }),
    ).toBeDisabled();
  });

  it('submits the trimmed new name and keeps the editor open on failure', async () => {
    const onRename = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    render(
      <SavedPlaces
        analyses={analyses}
        onOpen={vi.fn()}
        onAdd={vi.fn()}
        onDelete={vi.fn()}
        onRename={onRename}
        onSaveAs={vi.fn().mockResolvedValue(true)}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: "Rename Joe's Pizza" }));
    const input = screen.getByRole('textbox', { name: 'Analysis name' });
    fireEvent.change(input, { target: { value: '  New display name  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));

    await waitFor(() => {
      expect(onRename).toHaveBeenCalledWith(analyses[0], 'New display name');
    });
    expect(input).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
    await waitFor(() => {
      expect(
        screen.queryByRole('textbox', { name: 'Analysis name' }),
      ).toBeNull();
    });
  });

  it('rejects blank and overlong names and allows cancelling the editor', () => {
    const onRename = vi.fn().mockResolvedValue(true);
    render(
      <SavedPlaces
        analyses={analyses}
        onOpen={vi.fn()}
        onAdd={vi.fn()}
        onDelete={vi.fn()}
        onRename={onRename}
        onSaveAs={vi.fn().mockResolvedValue(true)}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: "Rename Joe's Pizza" }));
    const input = screen.getByRole('textbox', { name: 'Analysis name' });
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Analysis name cannot be empty.',
    );
    expect(onRename).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: 'a'.repeat(201) } });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Analysis name must not exceed 200 characters.',
    );
    expect(onRename).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(
      screen.queryByRole('textbox', { name: 'Analysis name' }),
    ).not.toBeInTheDocument();
  });

  it('creates a separately named copy and leaves the form open on failure', async () => {
    const onSaveAs = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    render(
      <SavedPlaces
        analyses={analyses}
        onOpen={vi.fn()}
        onAdd={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn().mockResolvedValue(true)}
        onSaveAs={onSaveAs}
      />,
    );

    fireEvent.click(
      screen.getByRole('button', { name: "Save As Joe's Pizza" }),
    );
    const input = screen.getByRole('textbox', { name: 'Copy name' });
    expect(input).toHaveValue("Joe's Pizza copy");
    fireEvent.change(input, { target: { value: '  Archived pizza  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save copy' }));

    await waitFor(() => {
      expect(onSaveAs).toHaveBeenCalledWith(analyses[0], 'Archived pizza');
    });
    expect(input).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save copy' }));
    await waitFor(() => {
      expect(screen.queryByRole('textbox', { name: 'Copy name' })).toBeNull();
    });
  });

  it('rejects invalid copy names without invoking Save As', () => {
    const onSaveAs = vi.fn().mockResolvedValue(true);
    render(
      <SavedPlaces
        analyses={analyses}
        onOpen={vi.fn()}
        onAdd={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn().mockResolvedValue(true)}
        onSaveAs={onSaveAs}
      />,
    );

    fireEvent.click(
      screen.getByRole('button', { name: "Save As Joe's Pizza" }),
    );
    const input = screen.getByRole('textbox', { name: 'Copy name' });
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save copy' }));

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Analysis name cannot be empty.',
    );
    expect(onSaveAs).not.toHaveBeenCalled();
  });

  it('rejects an overlong copy name and allows cancelling Save As', () => {
    const onSaveAs = vi.fn().mockResolvedValue(true);
    render(
      <SavedPlaces
        analyses={analyses}
        onOpen={vi.fn()}
        onAdd={vi.fn()}
        onDelete={vi.fn()}
        onRename={vi.fn().mockResolvedValue(true)}
        onSaveAs={onSaveAs}
      />,
    );

    fireEvent.click(
      screen.getByRole('button', { name: "Save As Joe's Pizza" }),
    );
    const input = screen.getByRole('textbox', { name: 'Copy name' });
    fireEvent.change(input, { target: { value: 'a'.repeat(201) } });
    fireEvent.click(screen.getByRole('button', { name: 'Save copy' }));

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Analysis name must not exceed 200 characters.',
    );
    expect(onSaveAs).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(
      screen.queryByRole('textbox', { name: 'Copy name' }),
    ).not.toBeInTheDocument();
  });
});
