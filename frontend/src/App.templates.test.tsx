import type { ReactNode } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { analysisTemplatesApi } from './analysisTemplatesApi';
import { targetsApi } from './targetsApi';

const auth = vi.hoisted(() => ({
  signedIn: true,
  userId: 'owner-one',
  getToken: vi.fn(),
}));
vi.mock('@clerk/clerk-react', () => ({
  SignedIn: ({ children }: { children: ReactNode }) =>
    auth.signedIn ? children : null,
  SignedOut: ({ children }: { children: ReactNode }) =>
    auth.signedIn ? null : children,
  SignInButton: ({ children }: { children: ReactNode }) => children,
  UserButton: () => null,
  useAuth: () => auth,
}));
vi.mock('./targetsApi', () => ({
  targetsApi: { list: vi.fn(), listSavedAnalyses: vi.fn() },
}));
vi.mock('./analysisTemplatesApi', () => ({
  analysisTemplatesApi: { list: vi.fn() },
}));

beforeEach(() => {
  vi.resetAllMocks();
  auth.signedIn = true;
  auth.userId = 'owner-one';
  auth.getToken.mockResolvedValue('session');
  vi.mocked(targetsApi.list).mockResolvedValue([]);
  vi.mocked(targetsApi.listSavedAnalyses).mockResolvedValue([]);
  vi.mocked(analysisTemplatesApi.list).mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  window.history.replaceState({}, '', '/');
});

describe('Analysis Templates application navigation', () => {
  it('opens templates independently of places and supports navigation, back/forward, and a direct reload', async () => {
    window.history.replaceState({}, '', '/analysis-templates');
    const page = render(<App />);
    await screen.findByText('No templates yet');
    expect(targetsApi.list).not.toHaveBeenCalled();
    expect(
      screen.getByRole('link', { name: 'Analysis Templates' }),
    ).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByRole('link', { name: 'My Places' }));
    await screen.findByText('Your collection starts here');
    expect(window.location.pathname).toBe('/');
    fireEvent.click(screen.getByRole('link', { name: 'Analysis Templates' }));
    await screen.findByText('No templates yet');
    expect(window.location.pathname).toBe('/analysis-templates');
    act(() => {
      window.history.replaceState({}, '', '/');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await screen.findByText('Your collection starts here');
    act(() => {
      window.history.replaceState({}, '', '/analysis-templates');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await screen.findByText('No templates yet');
    page.unmount();
    render(<App />);
    await screen.findByText('No templates yet');
    expect(analysisTemplatesApi.list).toHaveBeenCalledTimes(4);
  });

  it('retains normal modified-link behavior', async () => {
    render(<App />);
    await screen.findByText('Your collection starts here');
    const link = screen.getByRole('link', { name: 'Analysis Templates' });
    // Suppress jsdom's unsupported document navigation after React handles it.
    const preventNavigation = (event: MouseEvent) => event.preventDefault();
    document.addEventListener('click', preventNavigation);
    fireEvent.click(link, {
      ctrlKey: true,
    });
    document.removeEventListener('click', preventNavigation);
    expect(window.location.pathname).toBe('/');
    expect(analysisTemplatesApi.list).not.toHaveBeenCalled();
  });

  it('requires sign-in even on the direct template URL', () => {
    auth.signedIn = false;
    window.history.replaceState({}, '', '/analysis-templates');
    render(<App />);
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(
      screen.queryByRole('navigation', { name: 'Primary' }),
    ).not.toBeInTheDocument();
    expect(analysisTemplatesApi.list).not.toHaveBeenCalled();
  });

  it('discards the prior users templates when the Clerk account changes', async () => {
    window.history.replaceState({}, '', '/analysis-templates');
    vi.mocked(analysisTemplatesApi.list)
      .mockResolvedValueOnce([
        {
          id: 'private',
          name: 'Private template',
          questions: ['Private question?'],
          createdAt: '',
          updatedAt: '',
        },
      ])
      .mockResolvedValueOnce([]);
    const page = render(<App />);
    await screen.findByText('Private template');
    auth.userId = 'owner-two';
    page.rerender(<App />);
    expect(screen.queryByText('Private template')).not.toBeInTheDocument();
    await screen.findByText('No templates yet');
    expect(analysisTemplatesApi.list).toHaveBeenCalledTimes(2);
  });

  it('does not issue a template request when the user leaves before their token resolves', async () => {
    let resolveToken!: (value: string) => void;
    auth.getToken.mockReturnValue(
      new Promise((resolve) => {
        resolveToken = resolve;
      }),
    );
    window.history.replaceState({}, '', '/analysis-templates');
    const page = render(<App />);
    await waitFor(() => expect(auth.getToken).toHaveBeenCalledOnce());
    page.unmount();
    await act(async () => resolveToken('session'));
    expect(analysisTemplatesApi.list).not.toHaveBeenCalled();
  });
});
