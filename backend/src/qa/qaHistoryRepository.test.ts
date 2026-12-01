import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../db/client.js';
import { qaHistory, type QaHistory } from '../db/schema.js';

const { requireTargetMock } = vi.hoisted(() => ({
  requireTargetMock: vi.fn(),
}));

vi.mock('../analysisTargets/analysisTargetRepository.js', () => ({
  requireAnalysisTargetForOwner: requireTargetMock,
}));

import { saveQaHistoryForOwnedTarget } from './qaHistoryRepository.js';

const returning = vi.fn();
const values = vi.fn();
const insert = vi.fn();

const db = { insert } as unknown as Database;

const user = { userId: 'user-a' };
const targetId = '11111111-1111-4111-8111-111111111111';
const question = 'How is the service?';

const response: QaHistory['response'] = {
  status: 'answered',
  answer: 'Customers report slow service.',
  reviewsUsed: 1,
  totalReviews: 2,
};

const savedRecord: QaHistory = {
  id: '22222222-2222-4222-8222-222222222222',
  analysisTargetId: targetId,
  question,
  response,
  createdAt: new Date('2026-12-01T00:00:00Z'),
};

describe('S3-006 Q&A history persistence', () => {
  beforeEach(() => {
    vi.resetAllMocks();

    requireTargetMock.mockResolvedValue({
      id: targetId,
    });

    insert.mockReturnValue({ values });
    values.mockReturnValue({ returning });
    returning.mockResolvedValue([savedRecord]);
  });

  it('saves a question and complete response for an owned target', async () => {
    const result = await saveQaHistoryForOwnedTarget(
      db,
      user,
      targetId,
      question,
      response,
    );

    expect(requireTargetMock).toHaveBeenCalledWith(db, user, targetId);

    expect(insert).toHaveBeenCalledWith(qaHistory);

    expect(values).toHaveBeenCalledWith({
      analysisTargetId: targetId,
      question,
      response,
    });

    expect(returning).toHaveBeenCalledOnce();
    expect(result).toEqual(savedRecord);
  });

  it('does not insert history when ownership verification fails', async () => {
    const accessError = new Error('Analysis target was not found.');

    requireTargetMock.mockRejectedValue(accessError);

    await expect(
      saveQaHistoryForOwnedTarget(
        db,
        { userId: 'user-b' },
        targetId,
        question,
        response,
      ),
    ).rejects.toBe(accessError);

    expect(insert).not.toHaveBeenCalled();
  });

  it('preserves insufficient-evidence responses', async () => {
    const insufficientResponse: QaHistory['response'] = {
      status: 'insufficient_evidence',
      answer: 'The reviews do not mention parking.',
      reviewsUsed: 1,
      totalReviews: 2,
    };

    returning.mockResolvedValue([
      {
        ...savedRecord,
        response: insufficientResponse,
      },
    ]);

    const result = await saveQaHistoryForOwnedTarget(
      db,
      user,
      targetId,
      question,
      insufficientResponse,
    );

    expect(values).toHaveBeenCalledWith({
      analysisTargetId: targetId,
      question,
      response: insufficientResponse,
    });

    expect(result.response).toEqual(insufficientResponse);
  });

  it('throws an error when no inserted record is returned', async () => {
    returning.mockResolvedValue([]);

    await expect(
      saveQaHistoryForOwnedTarget(db, user, targetId, question, response),
    ).rejects.toThrow('Failed to save Q&A history.');
  });

  it('propagates database insertion failures', async () => {
    const databaseError = new Error('Database unavailable.');

    returning.mockRejectedValue(databaseError);

    await expect(
      saveQaHistoryForOwnedTarget(db, user, targetId, question, response),
    ).rejects.toBe(databaseError);
  });
});
