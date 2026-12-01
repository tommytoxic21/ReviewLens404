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
import AnalysisTemplates from './AnalysisTemplates';
import AnalysisTemplateForm from './AnalysisTemplateForm';
import {
  analysisTemplatesApi,
  type AnalysisTemplate,
} from '../analysisTemplatesApi';

const auth = vi.hoisted(() => ({ getToken: vi.fn() }));
vi.mock('@clerk/clerk-react', () => ({ useAuth: () => auth }));
vi.mock('../analysisTemplatesApi', () => ({
  analysisTemplatesApi: {
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
  },
}));

const template: AnalysisTemplate = {
  id: 'template-one',
  name: 'Service insights',
  questions: ['What works?', 'What needs improvement?'],
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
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
const change = (name: string, value: string) =>
  fireEvent.change(screen.getByRole('textbox', { name }), {
    target: { value },
  });
const click = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  vi.resetAllMocks();
  auth.getToken.mockResolvedValue('session');
  vi.mocked(analysisTemplatesApi.list).mockResolvedValue([]);
  vi.mocked(analysisTemplatesApi.get).mockResolvedValue(template);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('analysis template management', () => {
  it('loads persisted templates and shows an empty state before creating a trimmed ordered template', async () => {
    vi.mocked(analysisTemplatesApi.create).mockImplementation(
      async (_token, input) => ({ ...template, ...input }),
    );
    const page = render(<AnalysisTemplates />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading templates');
    expect(
      screen.getByRole('button', { name: 'Create template' }),
    ).toBeDisabled();
    await screen.findByText('No templates yet');
    click('Create template');
    change('Template name', '  Cafe questions  ');
    change('Question 1', '  First question?  ');
    click('Add question');
    change('Question 2', 'Second question?');
    click('Move question 2 up');
    expect(screen.getByLabelText('Question 1')).toHaveValue('Second question?');
    click('Save template');
    await screen.findByText('Template created successfully.');
    expect(analysisTemplatesApi.create).toHaveBeenCalledExactlyOnceWith(
      'session',
      {
        name: 'Cafe questions',
        questions: ['Second question?', 'First question?'],
      },
    );
    const card = screen.getByRole('article', { name: 'Cafe questions' });
    expect(
      within(card)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Second question?', 'First question?']);
    const persisted = await vi.mocked(analysisTemplatesApi.create).mock
      .results[0].value;
    vi.mocked(analysisTemplatesApi.list).mockResolvedValue([persisted]);
    page.unmount();
    render(<AnalysisTemplates />);
    await screen.findByRole('article', { name: 'Cafe questions' });
    expect(analysisTemplatesApi.list).toHaveBeenCalledTimes(2);
  });

  it('retrieves the selected template, renames it, edits, adds, removes, and reorders questions', async () => {
    vi.mocked(analysisTemplatesApi.list).mockResolvedValue([
      template,
      { ...template, id: 'other', name: 'Other template' },
    ]);
    const pending = deferred<AnalysisTemplate>();
    vi.mocked(analysisTemplatesApi.get).mockReturnValueOnce(pending.promise);
    vi.mocked(analysisTemplatesApi.update).mockImplementation(
      async (_token, _id, input) => ({ ...template, ...input }),
    );
    render(<AnalysisTemplates />);
    await screen.findByRole('article', { name: template.name });
    click(`Edit ${template.name}`);
    expect(screen.getByRole('status')).toHaveTextContent('Updating templates');
    expect(
      screen.getByRole('button', { name: 'Edit Other template' }),
    ).toBeDisabled();
    await act(async () => pending.resolve(template));
    expect(analysisTemplatesApi.get).toHaveBeenCalledWith(
      'session',
      template.id,
    );
    change('Template name', '  Updated name  ');
    change('Question 1', '  Updated question?  ');
    click('Add question');
    change('Question 3', 'New question?');
    click('Move question 1 down');
    click('Remove question 1');
    click('Save template');
    await screen.findByText('Template updated successfully.');
    expect(analysisTemplatesApi.update).toHaveBeenCalledExactlyOnceWith(
      'session',
      template.id,
      {
        name: 'Updated name',
        questions: ['Updated question?', 'New question?'],
      },
    );
    expect(
      screen.getByRole('article', { name: 'Other template' }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('article', { name: 'Updated name' }))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Updated question?', 'New question?']);
  });

  it('keeps drafts after failed create/update and permits retry or cancel without writes', async () => {
    vi.mocked(analysisTemplatesApi.create)
      .mockRejectedValueOnce(new Error('Server unavailable.'))
      .mockResolvedValueOnce(template);
    render(<AnalysisTemplates />);
    await screen.findByText('No templates yet');
    click('Create template');
    change('Template name', 'Draft');
    change('Question 1', 'Draft question?');
    click('Save template');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Server unavailable.',
    );
    expect(screen.getByLabelText('Template name')).toHaveValue('Draft');
    expect(
      screen.queryByText('Template created successfully.'),
    ).not.toBeInTheDocument();
    click('Save template');
    await screen.findByText('Template created successfully.');
    vi.mocked(analysisTemplatesApi.update).mockRejectedValue(
      new Error('Template was not found.'),
    );
    click(`Edit ${template.name}`);
    await screen.findByLabelText('Template name');
    change('Template name', 'Unsaved rename');
    click('Save template');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Template was not found.',
    );
    expect(screen.getByLabelText('Template name')).toHaveValue(
      'Unsaved rename',
    );
    click('Cancel');
    expect(
      screen.getByRole('article', { name: template.name }),
    ).toBeInTheDocument();
    expect(analysisTemplatesApi.update).toHaveBeenCalledTimes(1);
  });

  it('confirms deletion, retains the template on failure, and removes only the selected template after success', async () => {
    vi.mocked(analysisTemplatesApi.list).mockResolvedValue([
      template,
      { ...template, id: 'other', name: 'Other template' },
    ]);
    const confirm = vi
      .spyOn(window, 'confirm')
      .mockReturnValueOnce(false)
      .mockReturnValue(true);
    vi.mocked(analysisTemplatesApi.remove)
      .mockRejectedValueOnce(new Error('Delete unavailable.'))
      .mockResolvedValueOnce(undefined);
    render(<AnalysisTemplates />);
    await screen.findByRole('article', { name: template.name });
    click(`Delete ${template.name}`);
    expect(confirm).toHaveBeenCalledWith(
      expect.stringContaining(template.name),
    );
    expect(analysisTemplatesApi.remove).not.toHaveBeenCalled();
    click(`Delete ${template.name}`);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Delete unavailable.',
    );
    expect(
      screen.getByRole('article', { name: template.name }),
    ).toBeInTheDocument();
    click(`Delete ${template.name}`);
    await screen.findByText('Template deleted successfully.');
    expect(analysisTemplatesApi.remove).toHaveBeenLastCalledWith(
      'session',
      template.id,
    );
    expect(
      screen.queryByRole('article', { name: template.name }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('article', { name: 'Other template' }),
    ).toBeInTheDocument();
  });

  it('disables all form actions during a save and returns to the empty state when the last template is deleted', async () => {
    const pending = deferred<AnalysisTemplate>();
    vi.mocked(analysisTemplatesApi.create).mockReturnValue(pending.promise);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(analysisTemplatesApi.remove).mockResolvedValue(undefined);
    render(<AnalysisTemplates />);
    await screen.findByText('No templates yet');
    click('Create template');
    change('Template name', 'Name');
    change('Question 1', 'Question?');
    click('Save template');
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByLabelText('Template name')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add question' })).toBeDisabled();
    await act(async () => pending.resolve(template));
    click(`Delete ${template.name}`);
    await screen.findByText('No templates yet');
  });

  it.each([new Error('Offline'), 'untyped error'])(
    'shows a list error and supports retry (%s)',
    async (error) => {
      vi.mocked(analysisTemplatesApi.list)
        .mockRejectedValueOnce(error)
        .mockResolvedValueOnce([template]);
      render(<AnalysisTemplates />);
      expect(await screen.findByRole('alert')).toHaveTextContent(
        error instanceof Error ? 'Offline' : 'Could not load your templates.',
      );
      expect(screen.queryByText('No templates yet')).not.toBeInTheDocument();
      click('Retry loading templates');
      await screen.findByRole('article', { name: template.name });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    },
  );

  it('shows errors opening or deleting templates without losing the list', async () => {
    vi.mocked(analysisTemplatesApi.list).mockResolvedValue([template]);
    vi.mocked(analysisTemplatesApi.get)
      .mockRejectedValueOnce(new Error('Not found.'))
      .mockRejectedValueOnce(null);
    vi.mocked(analysisTemplatesApi.remove).mockRejectedValue(null);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<AnalysisTemplates />);
    await screen.findByRole('article', { name: template.name });
    click(`Edit ${template.name}`);
    expect(await screen.findByRole('alert')).toHaveTextContent('Not found.');
    click(`Edit ${template.name}`);
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not open this template.',
      ),
    );
    click(`Delete ${template.name}`);
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not delete this template.',
      ),
    );
    expect(
      screen.getByRole('article', { name: template.name }),
    ).toBeInTheDocument();
  });

  it('reports expired sessions before issuing an API request', async () => {
    auth.getToken.mockResolvedValue(null);
    render(<AnalysisTemplates />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Your session has expired. Please sign in again.',
    );
    expect(analysisTemplatesApi.list).not.toHaveBeenCalled();
  });

  it.each(['resolve', 'reject'] as const)(
    'ignores a stale list %s after unmount',
    async (outcome) => {
      const pending = deferred<AnalysisTemplate[]>();
      vi.mocked(analysisTemplatesApi.list)
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValueOnce([template]);
      const page = render(<AnalysisTemplates />);
      await waitFor(() =>
        expect(analysisTemplatesApi.list).toHaveBeenCalledTimes(1),
      );
      const signal = vi.mocked(analysisTemplatesApi.list).mock.calls[0][1];
      page.unmount();
      expect(signal?.aborted).toBe(true);
      render(<AnalysisTemplates />);
      await screen.findByRole('article', { name: template.name });
      await act(async () =>
        outcome === 'resolve'
          ? pending.resolve([])
          : pending.reject(new Error('Stale failure')),
      );
      expect(
        screen.getByRole('article', { name: template.name }),
      ).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    },
  );
});

describe('reusable template editor validation', () => {
  it.each([
    { name: ' \n\t', questions: ['Question?'] },
    { name: 'n'.repeat(201), questions: ['Question?'] },
    { name: 'bad\0name', questions: ['Question?'] },
    { name: 'Valid', questions: [] },
    { name: 'Valid', questions: Array(6).fill('Question?') },
    { name: 'Valid', questions: [' \t\n\u00a0'] },
    { name: 'Valid', questions: ['q'.repeat(501)] },
    { name: 'Valid', questions: ['bad\0question'] },
  ])('rejects invalid values before saving ($name)', (initialValue) => {
    const onSave = vi.fn();
    render(
      <AnalysisTemplateForm
        initialValue={initialValue}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );
    click('Save template');
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('limits question controls to one through five and accepts boundary lengths', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <AnalysisTemplateForm
        initialValue={{ name: 'n'.repeat(200), questions: ['q'.repeat(500)] }}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );
    expect(
      screen.getByRole('button', { name: 'Remove question 1' }),
    ).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Move question 1 up' }),
    ).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Move question 1 down' }),
    ).toBeDisabled();
    for (let i = 2; i <= 5; i++) {
      click('Add question');
      change(`Question ${i}`, 'Question?');
    }
    expect(screen.getByRole('button', { name: 'Add question' })).toBeDisabled();
    click('Save template');
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith({
        name: 'n'.repeat(200),
        questions: ['q'.repeat(500), ...Array(4).fill('Question?')],
      }),
    );
  });

  it('reports an unexpected save failure and leaves the form editable', async () => {
    render(
      <AnalysisTemplateForm
        initialValue={template}
        onSave={vi.fn().mockRejectedValue(null)}
        onCancel={vi.fn()}
      />,
    );
    click('Save template');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not save this template.',
    );
    expect(screen.getByLabelText('Template name')).not.toBeDisabled();
  });
});
