import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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

  it('opens the exact selected place', () => {
    const onOpen = vi.fn();
    render(
      <SavedPlaces
        analyses={analyses}
        onOpen={onOpen}
        onAdd={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: "Open Joe's Pizza dashboard" }),
    );
    expect(onOpen).toHaveBeenCalledOnce();
    expect(onOpen).toHaveBeenCalledWith('target-joe');
  });

  it('switches between card and list layouts', () => {
    render(
      <SavedPlaces
        analyses={analyses}
        onOpen={vi.fn()}
        onAdd={vi.fn()}
        onDelete={vi.fn()}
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
});
