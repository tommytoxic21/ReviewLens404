import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../db/client.js';
import { AnalysisTargetAccessError } from '../analysisTargets/analysisTargetRepository.js';

const { contextMock, saveHistoryMock, listReviewsMock } = vi.hoisted(() => ({
  contextMock: vi.fn(),
  listReviewsMock: vi.fn(),
  saveHistoryMock: vi.fn(),
}));

vi.mock('./reviewContext.js', () => ({
  buildReviewContext: contextMock,
}));

vi.mock('../reviews/reviewRepository.js', () => ({
  listReviewsForOwnedTarget: listReviewsMock,
}));

vi.mock('./qaHistoryRepository.js', () => ({
  saveQaHistoryForOwnedTarget: saveHistoryMock,
}));

import { answerQuestionForTarget } from './qaService.js';
import type { ReviewContext } from './reviewContext.js';
import type { Review } from '../db/schema.js';
import type { ReviewQaModel } from './openAiReviewQa.js';

const db = {} as Database;
const user = { userId: 'user-a' };
const targetId = '11111111-1111-4111-8111-111111111111';

const evidence = {
  targetId,
  targetName: 'Target A',
  targetPlatform: 'google',
  totalReviewCount: 2,
  reviews: [
    { id: 'review-1', rating: 2, text: 'Slow service', reviewedAt: null },
  ],
};

function storedReview(review: ReviewContext['reviews'][number]): Review {
  return {
    ...review,
    analysisTargetId: targetId,
    sourceReviewId: null,
    reviewerName: null,
    reviewUrl: null,
    reviewDate: review.reviewedAt,
    sourceMetadata: { internal: 'not public' },
    createdAt: new Date(),
  };
}

describe('S2-010/011/012 and S3-006 review Q&A orchestration', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    contextMock.mockResolvedValue(evidence);
    saveHistoryMock.mockResolvedValue({});
    listReviewsMock.mockImplementation(async () => {
      const context = (await contextMock.mock.results.at(-1)
        ?.value) as ReviewContext;
      return context.reviews.map(storedReview);
    });
  });

  it('sends only the selected owned target context to the model and persists the response', async () => {
    const answer = vi.fn().mockResolvedValue({
      status: 'answered',
      supportingReviewIds: ['review-1'],
      answer: 'Several reviews mention slow service.',
    });

    const model: ReviewQaModel = { answer };

    const expectedResponse = {
      status: 'answered',
      answer: 'Several reviews mention slow service.',
      reviewsUsed: 1,
      totalReviews: 2,
      evidence: [
        {
          ...evidence.reviews[0],
          analysisTargetId: targetId,
          sourceReviewId: null,
          reviewerName: null,
          reviewUrl: null,
        },
      ],
    };

    const expected = {
      ...expectedResponse,
      supportingReviews: expectedResponse.evidence,
    };

    await expect(
      answerQuestionForTarget(
        db,
        user,
        targetId,
        'What do customers dislike?',
        model,
      ),
    ).resolves.toEqual(expected);

    expect(contextMock).toHaveBeenCalledWith(db, user, targetId);
    expect(answer).toHaveBeenCalledWith('What do customers dislike?', evidence);

    expect(saveHistoryMock).toHaveBeenCalledExactlyOnceWith(
      db,
      user,
      targetId,
      'What do customers dislike?',
      expected,
    );
  });

  it('preserves the insufficient-evidence status and explanation', async () => {
    const model: ReviewQaModel = {
      answer: vi.fn().mockResolvedValue({
        status: 'insufficient_evidence',
        answer: 'None of these reviews describe parking safety at night.',
        supportingReviewIds: ['review-1'],
      }),
    };

    const result = await answerQuestionForTarget(
      db,
      user,
      targetId,
      'Is parking safe at night?',
      model,
    );

    expect(result.status).toBe('insufficient_evidence');
    expect(result.answer).toMatch(/parking safety/);
    expect(result.evidence).toEqual([]);
    expect(result.supportingReviews).toEqual([]);
    expect(listReviewsMock).not.toHaveBeenCalled();

    expect(saveHistoryMock).toHaveBeenCalledExactlyOnceWith(
      db,
      user,
      targetId,
      'Is parking safe at night?',
      result,
    );
  });

  it('S3-013: resolves selected IDs to persisted excerpts and metadata, ignoring fabricated fields', async () => {
    const reviews = [
      evidence.reviews[0]!,
      { id: 'review-2', text: 'Friendly staff.', rating: 5, reviewedAt: null },
      {
        id: 'review-3',
        text: 'Unrelated parking comment.',
        rating: 3,
        reviewedAt: null,
      },
    ];
    contextMock.mockResolvedValue({
      ...evidence,
      reviews,
      totalReviewCount: 3,
    });
    listReviewsMock.mockResolvedValue(
      reviews.map((review) => ({
        ...storedReview(review),
        text: `  ${review.text} Additional persisted text outside the supplied excerpt.`,
        sourceReviewId: `source-${review.id}`,
        reviewerName: 'Stored reviewer',
        reviewDate: '2026-11-30',
        reviewUrl: 'https://example.com/review',
      })),
    );
    const result = await answerQuestionForTarget(
      db,
      user,
      targetId,
      'How is service?',
      {
        answer: vi.fn().mockResolvedValue({
          status: 'answered',
          answer: 'Service experiences vary.',
          supportingReviewIds: ['unknown', 'review-2', 'review-2', 'review-1'],
          evidence: [
            {
              id: 'fake',
              text: 'Invented quotation',
              reviewerName: 'Invented name',
            },
          ],
        }),
      },
    );
    expect(result.supportingReviews).toEqual(
      result.evidence.map((review) => ({
        ...review,
        text: `  ${review.text} Additional persisted text outside the supplied excerpt.`,
      })),
    );
    expect(result).toEqual({
      supportingReviews: result.supportingReviews,
      status: 'answered',
      answer: 'Service experiences vary.',
      reviewsUsed: 3,
      totalReviews: 3,
      evidence: [reviews[1]!, reviews[0]!].map((review) => ({
        ...review,
        analysisTargetId: targetId,
        sourceReviewId: `source-${review.id}`,
        reviewerName: 'Stored reviewer',
        reviewedAt: '2026-11-30',
        reviewUrl: 'https://example.com/review',
      })),
    });
    expect(listReviewsMock).toHaveBeenCalledExactlyOnceWith(db, user, targetId);
    expect(saveHistoryMock).toHaveBeenCalledWith(
      db,
      user,
      targetId,
      'How is service?',
      result,
    );
  });

  it('S3-013: caps unique valid excerpts at five without adding unselected reviews', async () => {
    const reviews = Array.from({ length: 8 }, (_, i) => ({
      id: `review-${i}`,
      text: `Service comment ${i}`,
      rating: 3,
      reviewedAt: null,
    }));
    contextMock.mockResolvedValue({
      ...evidence,
      reviews,
      totalReviewCount: 8,
    });
    const result = await answerQuestionForTarget(
      db,
      user,
      targetId,
      'How is service?',
      {
        answer: vi.fn().mockResolvedValue({
          status: 'answered',
          answer: 'Service varies.',
          supportingReviewIds: [
            'unknown',
            'review-7',
            'review-7',
            'review-6',
            'review-5',
            'review-4',
            'review-3',
            'review-2',
          ],
        }),
      },
    );
    expect(result.evidence.map((review) => review.id)).toEqual([
      'review-7',
      'review-6',
      'review-5',
      'review-4',
      'review-3',
    ]);
    expect(result.reviewsUsed).toBe(8);
    expect(result.supportingReviews.map((review) => review.id)).toEqual([
      'review-7',
      'review-6',
      'review-5',
      'review-4',
      'review-3',
      'review-2',
    ]);
    expect(
      result.supportingReviews.some((review) => review.id === 'review-1'),
    ).toBe(false);
    expect(saveHistoryMock).toHaveBeenCalledWith(
      db,
      user,
      targetId,
      'How is service?',
      result,
    );
  });

  it.each(['empty', 'unknown', 'outside-context', 'deleted', 'changed'])(
    'S3-013: rejects an answered result with no verifiable support (%s) without saving history',
    async (scenario) => {
      const id =
        scenario === 'outside-context' ? 'outside-context' : 'review-1';
      if (scenario === 'outside-context') {
        listReviewsMock.mockResolvedValue([
          storedReview({ ...evidence.reviews[0]!, id }),
        ]);
      } else if (scenario === 'deleted') {
        listReviewsMock.mockResolvedValue([]);
      } else if (scenario === 'changed') {
        listReviewsMock.mockResolvedValue([
          storedReview({ ...evidence.reviews[0]!, text: 'Different text' }),
        ]);
      }
      await expect(
        answerQuestionForTarget(db, user, targetId, 'How is service?', {
          answer: vi.fn().mockResolvedValue({
            status: 'answered',
            answer: 'Service is slow.',
            supportingReviewIds:
              scenario === 'empty'
                ? []
                : scenario === 'unknown'
                  ? ['unknown']
                  : [id],
          }),
        }),
      ).rejects.toMatchObject({ statusCode: 502 });
      expect(saveHistoryMock).not.toHaveBeenCalled();
    },
  );

  it('S3-013: propagates ownership loss during evidence resolution without saving history', async () => {
    const error = new AnalysisTargetAccessError();
    listReviewsMock.mockRejectedValue(error);
    await expect(
      answerQuestionForTarget(db, user, targetId, 'How is service?', {
        answer: vi.fn().mockResolvedValue({
          status: 'answered',
          answer: 'Slow service.',
          supportingReviewIds: ['review-1'],
        }),
      }),
    ).rejects.toBe(error);
    expect(saveHistoryMock).not.toHaveBeenCalled();
  });

  it('S2-016: stops before the model when context authorization fails', async () => {
    const accessError = new AnalysisTargetAccessError();
    contextMock.mockRejectedValue(accessError);

    const answer = vi.fn();
    const otherUser = { userId: 'user-b' };

    await expect(
      answerQuestionForTarget(db, otherUser, targetId, 'What do reviews say?', {
        answer,
      }),
    ).rejects.toBe(accessError);

    expect(contextMock).toHaveBeenCalledWith(db, otherUser, targetId);
    expect(answer).not.toHaveBeenCalled();
    expect(saveHistoryMock).not.toHaveBeenCalled();
  });

  it('rejects empty target datasets without calling OpenAI', async () => {
    contextMock.mockResolvedValue({
      ...evidence,
      totalReviewCount: 0,
      reviews: [],
    });

    const answer = vi.fn();

    await expect(
      answerQuestionForTarget(db, user, targetId, 'Is it good?', { answer }),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(answer).not.toHaveBeenCalled();
    expect(saveHistoryMock).not.toHaveBeenCalled();
  });

  it('reports missing OpenAI configuration without pretending to answer', async () => {
    await expect(
      answerQuestionForTarget(db, user, targetId, 'Is it good?'),
    ).rejects.toMatchObject({ statusCode: 503 });

    expect(saveHistoryMock).not.toHaveBeenCalled();
  });

  it('S2-018/S2-019: switches Q&A context from A to B and back to A', async () => {
    const targetBId = '22222222-2222-4222-8222-222222222222';

    const contextA = {
      targetId,
      targetName: 'Battery Store',
      targetPlatform: 'google',
      totalReviewCount: 1,
      reviews: [
        {
          id: 'battery-review',
          rating: 5,
          text: 'Battery life lasts all day.',
          reviewedAt: null,
        },
      ],
    };

    const contextB = {
      targetId: targetBId,
      targetName: 'Service Desk',
      targetPlatform: 'google',
      totalReviewCount: 2,
      reviews: [
        {
          id: 'service-review-1',
          rating: 2,
          text: 'Customer service was slow.',
          reviewedAt: null,
        },
        {
          id: 'service-review-2',
          rating: 3,
          text: 'Customer service needs improvement.',
          reviewedAt: null,
        },
      ],
    };

    contextMock.mockImplementation(
      async (_database: Database, _user: typeof user, id: string) => {
        if (id === targetId) return contextA;
        if (id === targetBId) return contextB;
        throw new Error('Unexpected target.');
      },
    );

    const answer = vi
      .fn()
      .mockImplementation(
        async (_question: string, context: ReviewContext) => ({
          status: 'answered',
          answer: 'Answer based on the selected target.',
          supportingReviewIds: context.reviews.map((review) => review.id),
        }),
      );

    const model: ReviewQaModel = { answer };

    const first = await answerQuestionForTarget(
      db,
      user,
      targetId,
      'What do reviews say?',
      model,
    );

    const second = await answerQuestionForTarget(
      db,
      user,
      targetBId,
      'What do reviews say?',
      model,
    );

    const third = await answerQuestionForTarget(
      db,
      user,
      targetId,
      'What do reviews say?',
      model,
    );

    expect(first).toMatchObject({
      reviewsUsed: 1,
      totalReviews: 1,
    });

    expect(second).toMatchObject({
      reviewsUsed: 2,
      totalReviews: 2,
    });

    expect(third).toMatchObject({
      reviewsUsed: 1,
      totalReviews: 1,
    });

    expect(contextMock).toHaveBeenNthCalledWith(1, db, user, targetId);
    expect(contextMock).toHaveBeenNthCalledWith(2, db, user, targetBId);
    expect(contextMock).toHaveBeenNthCalledWith(3, db, user, targetId);

    expect(answer).toHaveBeenCalledTimes(3);

    expect(answer).toHaveBeenNthCalledWith(1, 'What do reviews say?', contextA);

    expect(answer).toHaveBeenNthCalledWith(2, 'What do reviews say?', contextB);

    expect(answer).toHaveBeenNthCalledWith(3, 'What do reviews say?', contextA);

    expect(JSON.stringify(answer.mock.calls[1]?.[1])).toContain(
      'Customer service',
    );

    expect(JSON.stringify(answer.mock.calls[1]?.[1])).not.toContain(
      'Battery life',
    );

    expect(saveHistoryMock).toHaveBeenCalledTimes(3);

    expect(saveHistoryMock).toHaveBeenNthCalledWith(
      1,
      db,
      user,
      targetId,
      'What do reviews say?',
      first,
    );

    expect(saveHistoryMock).toHaveBeenNthCalledWith(
      2,
      db,
      user,
      targetBId,
      'What do reviews say?',
      second,
    );

    expect(saveHistoryMock).toHaveBeenNthCalledWith(
      3,
      db,
      user,
      targetId,
      'What do reviews say?',
      third,
    );
  });

  it('S3-006: does not persist history when the AI provider fails', async () => {
    const providerError = new Error('AI service unavailable.');

    const model: ReviewQaModel = {
      answer: vi.fn().mockRejectedValue(providerError),
    };

    await expect(
      answerQuestionForTarget(db, user, targetId, 'How is the service?', model),
    ).rejects.toBe(providerError);

    expect(saveHistoryMock).not.toHaveBeenCalled();
  });

  it('S3-006: does not return success when history persistence fails', async () => {
    const databaseError = new Error('Database unavailable.');

    saveHistoryMock.mockRejectedValue(databaseError);

    const model: ReviewQaModel = {
      answer: vi.fn().mockResolvedValue({
        status: 'answered',
        answer: 'Customers report slow service.',
        supportingReviewIds: ['review-1'],
      }),
    };

    await expect(
      answerQuestionForTarget(db, user, targetId, 'How is the service?', model),
    ).rejects.toBe(databaseError);

    expect(model.answer).toHaveBeenCalledOnce();
    expect(saveHistoryMock).toHaveBeenCalledOnce();
  });
});
