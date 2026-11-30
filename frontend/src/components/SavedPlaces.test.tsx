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
      screen.getByRole('button', { name: "Save as Joe's Pizza" }),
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
      screen.getByRole('button', { name: "Save as Joe's Pizza" }),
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
      screen.getByRole('button', { name: "Save as Joe's Pizza" }),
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
