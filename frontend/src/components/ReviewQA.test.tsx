import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
  act,
} from '@testing-library/react';
import ReviewQA from './ReviewQA';
import type { QaResponse } from '../targetsApi';

afterEach(() => {
  cleanup();
});

describe('ReviewQA', () => {
  it('displays the active AnalysisTarget name', () => {
    const onAsk = vi.fn();

    render(<ReviewQA targetName="Test Restaurant" onAsk={onAsk} />);

    expect(
      screen.getByText(/ask a question about reviews for Test Restaurant/i),
    ).toBeInTheDocument();
  });

  it('fills the question field when a suggested question is selected', () => {
    const onAsk = vi.fn();
    render(<ReviewQA targetName="Test Restaurant" onAsk={onAsk} />);

    fireEvent.click(
      screen.getByRole('button', { name: 'How is the service?' }),
    );

    expect(screen.getByLabelText(/your question/i)).toHaveValue(
      'How is the service?',
    );
    expect(onAsk).not.toHaveBeenCalled();
  });

  it('submits a question and displays the AI response', async () => {
    const onAsk = vi.fn().mockResolvedValue({
      status: 'answered',
      answer: 'Customers love the food.',
      reviewsUsed: 2,
      totalReviews: 2,
    });

    render(<ReviewQA targetName="Test Restaurant" onAsk={onAsk} />);

    fireEvent.change(screen.getByLabelText(/your question/i), {
      target: { value: 'What do customers like?' },
    });

    fireEvent.click(screen.getByRole('button', { name: /ask reviewlens/i }));

    expect(onAsk).toHaveBeenCalledWith('What do customers like?');

    expect(
      await screen.findByText('Customers love the food.'),
    ).toBeInTheDocument();
  });

  it('shows an insufficient-evidence explanation immediately without a supporting section', async () => {
    const onAsk = vi.fn().mockResolvedValue({
      status: 'insufficient_evidence',
      answer: 'The reviews do not mention parking.',
      reviewsUsed: 2,
      totalReviews: 2,
      evidence: [],
    });
    render(<ReviewQA targetName="Cafe" onAsk={onAsk} />);
    fireEvent.change(screen.getByLabelText(/your question/i), {
      target: { value: 'Is parking available?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ask ReviewLens' }));
    expect(
      await screen.findByText('Insufficient evidence'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('The reviews do not mention parking.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('region', { name: 'Supporting Evidence' }),
    ).not.toBeInTheDocument();
  });

  it('prevents empty questions from being submitted', () => {
    const onAsk = vi.fn();

    render(<ReviewQA targetName="Test Restaurant" onAsk={onAsk} />);

    const button = screen.getByRole('button', { name: /ask reviewlens/i });

    expect(button).toBeDisabled();
    expect(onAsk).not.toHaveBeenCalled();
  });

  it('displays an error when the AI request fails', async () => {
    const onAsk = vi
      .fn()
      .mockRejectedValue(
        new Error(
          'The AI service did not return verifiable supporting reviews. Please try again.',
        ),
      );

    render(<ReviewQA targetName="Test Restaurant" onAsk={onAsk} />);

    fireEvent.change(screen.getByLabelText(/your question/i), {
      target: { value: 'What are the common complaints?' },
    });

    fireEvent.click(screen.getByRole('button', { name: /ask reviewlens/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'The AI service did not return verifiable supporting reviews. Please try again.',
      );
    });
    expect(
      screen.queryByRole('region', { name: 'ReviewLens answer' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('region', { name: 'Supporting Evidence' }),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText(/your question/i)).toHaveValue(
      'What are the common complaints?',
    );
    expect(
      screen.getByRole('button', { name: 'Ask ReviewLens' }),
    ).toBeEnabled();
  });

  it('displays a loading state while waiting for the AI', async () => {
    let resolveAsk!: (value: QaResponse) => void;

    const onAsk = vi.fn(
      () =>
        new Promise<QaResponse>((resolve) => {
          resolveAsk = resolve;
        }),
    );

    render(<ReviewQA targetName="Test Restaurant" onAsk={onAsk} />);

    fireEvent.change(screen.getByLabelText(/your question/i), {
      target: { value: 'What do customers think?' },
    });

    fireEvent.click(screen.getByRole('button', { name: /ask reviewlens/i }));

    expect(screen.getByRole('status')).toHaveTextContent(
      'Analyzing your reviews',
    );

    expect(
      screen.getByRole('button', { name: /analyzing reviews/i }),
    ).toBeDisabled();

    await act(async () => {
      resolveAsk({
        status: 'answered',
        answer: 'Customers generally like the service.',
        reviewsUsed: 2,
        totalReviews: 2,
      });
    });

    expect(
      await screen.findByText('Customers generally like the service.'),
    ).toBeInTheDocument();

    expect(
      screen.getByRole('button', { name: /ask reviewlens/i }),
    ).toBeEnabled();
  });
});
