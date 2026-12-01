import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../db/client.js';
import { AnalysisTargetAccessError } from '../analysisTargets/analysisTargetRepository.js';

const { contextMock, saveHistoryMock } = vi.hoisted(() => ({
  contextMock: vi.fn(),
  saveHistoryMock: vi.fn(),
}));

vi.mock('./reviewContext.js', () => ({
  buildReviewContext: contextMock,
}));

vi.mock('./qaHistoryRepository.js', () => ({
  saveQaHistoryForOwnedTarget: saveHistoryMock,
}));

import { answerQuestionForTarget } from './qaService.js';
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

describe('S2-010/011/012 and S3-006 review Q&A orchestration', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    contextMock.mockResolvedValue(evidence);
    saveHistoryMock.mockResolvedValue({});
  });

  it('sends only the selected owned target context to the model and persists the response', async () => {
    const answer = vi.fn().mockResolvedValue({
      status: 'answered',
      answer: 'Several reviews mention slow service.',
    });

    const model: ReviewQaModel = { answer };

    const expectedResponse = {
      status: 'answered',
      answer: 'Several reviews mention slow service.',
      reviewsUsed: 1,
      totalReviews: 2,
      evidence: evidence.reviews,
    };

    await expect(
      answerQuestionForTarget(
        db,
        user,
        targetId,
        'What do customers dislike?',
        model,
      ),
    ).resolves.toEqual(expectedResponse);

    expect(contextMock).toHaveBeenCalledWith(db, user, targetId);
    expect(answer).toHaveBeenCalledWith('What do customers dislike?', evidence);

    expect(saveHistoryMock).toHaveBeenCalledExactlyOnceWith(
      db,
      user,
      targetId,
      'What do customers dislike?',
      expectedResponse,
    );
  });

  it('preserves the insufficient-evidence status and explanation', async () => {
    const model: ReviewQaModel = {
      answer: vi.fn().mockResolvedValue({
        status: 'insufficient_evidence',
        answer: 'None of these reviews describe parking safety at night.',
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

    expect(saveHistoryMock).toHaveBeenCalledExactlyOnceWith(
      db,
      user,
      targetId,
      'Is parking safe at night?',
      result,
    );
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

    const answer = vi.fn().mockResolvedValue({
      status: 'answered',
      answer: 'Answer based on the selected target.',
    });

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
      }),
    };

    await expect(
      answerQuestionForTarget(db, user, targetId, 'How is the service?', model),
    ).rejects.toBe(databaseError);

    expect(model.answer).toHaveBeenCalledOnce();
    expect(saveHistoryMock).toHaveBeenCalledOnce();
  });
});
