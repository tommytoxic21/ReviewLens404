import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthenticationContext } from '../authentication.js';
import type { Database } from '../db/client.js';
import type { AnalysisTarget, SavedAnalysis } from '../db/schema.js';

const requireAnalysisTargetForOwner = vi.hoisted(() => vi.fn());

vi.mock('../analysisTargets/analysisTargetRepository.js', () => ({
  requireAnalysisTargetForOwner,
}));

import { requireAnalysisTargetForOwner as requireOwnedTarget } from '../analysisTargets/analysisTargetRepository.js';
import {
  createSavedAnalysis,
  listSavedAnalysesForOwner,
  renameSavedAnalysisForOwner,
  requireSavedAnalysisForOwner,
  SavedAnalysisAccessError,
  SavedAnalysisValidationError,
} from './savedAnalysisRepository.js';

const owner: AuthenticationContext = { userId: 'owner-1' };
const targetId = '95e45525-b82f-4f07-906c-864b4611b4e8';
const analysisId = '98f8879e-e3ce-4996-a30a-54b3bc4c8b3f';

const target: AnalysisTarget = {
  id: targetId,
  ownerId: owner.userId,
  entityName: 'Detected Cafe',
  platform: 'google',
  sourceUrl: 'https://www.google.com/maps/place/Detected+Cafe',
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
};

const analysis: SavedAnalysis = {
  id: analysisId,
  ownerId: owner.userId,
  name: 'Cafe feedback',
  sourceUrl: target.sourceUrl,
  analysisTargetId: targetId,
  createdAt: new Date('2026-01-02T00:00:00.000Z'),
};

function createDatabase(rows: SavedAnalysis[] = [analysis]) {
  const returning = vi.fn();
  const values = vi.fn((value: Partial<SavedAnalysis>) => {
    returning.mockResolvedValue(rows[0] ? [{ ...rows[0], ...value }] : []);
    return { returning };
  });
  const insert = vi.fn().mockReturnValue({ values });
  const orderBy = vi.fn().mockResolvedValue(rows);
  const limit = vi.fn().mockResolvedValue(rows);
  const where = vi.fn().mockReturnValue({ orderBy, limit });
  const from = vi.fn().mockReturnValue({ where });
  const select = vi.fn().mockReturnValue({ from });
  const updateReturning = vi
    .fn()
    .mockResolvedValue([{ ...analysis, name: 'Updated cafe name' }]);
  const updateWhere = vi.fn().mockReturnValue({ returning: updateReturning });
  const set = vi.fn().mockReturnValue({ where: updateWhere });
  const update = vi.fn().mockReturnValue({ set });

  return {
    db: { insert, select, update } as unknown as Database,
    insert,
    values,
    returning,
    select,
    from,
    where,
    orderBy,
    limit,
    update,
    set,
    updateWhere,
    updateReturning,
  };
}

describe('saved analysis repository', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireOwnedTarget).mockResolvedValue(target);
  });

  it('creates an owned analysis using its target name and immutable source', async () => {
    const database = createDatabase();

    await expect(
      createSavedAnalysis(database.db, owner, {
        analysisTargetId: targetId,
      }),
    ).resolves.toMatchObject({
      ...analysis,
      name: target.entityName,
    });

    expect(requireOwnedTarget).toHaveBeenCalledWith(
      database.db,
      owner,
      targetId,
    );
    expect(database.values).toHaveBeenCalledWith({
      ownerId: owner.userId,
      name: target.entityName,
      sourceUrl: target.sourceUrl,
      analysisTargetId: target.id,
    });
  });

  it('trims a supplied name and rejects malformed IDs, blank names, and overlong names', async () => {
    const database = createDatabase();

    await expect(
      createSavedAnalysis(database.db, owner, {
        name: ' Cafe feedback ',
        analysisTargetId: targetId,
      }),
    ).resolves.toEqual(analysis);
    expect(database.values).toHaveBeenLastCalledWith({
      ownerId: owner.userId,
      name: 'Cafe feedback',
      sourceUrl: target.sourceUrl,
      analysisTargetId: target.id,
    });

    await expect(
      createSavedAnalysis(database.db, owner, {
        name: 'Cafe feedback',
        analysisTargetId: 'invalid-id',
      }),
    ).rejects.toBeInstanceOf(SavedAnalysisValidationError);
    await expect(
      createSavedAnalysis(database.db, owner, {
        name: '   ',
        analysisTargetId: targetId,
      }),
    ).rejects.toBeInstanceOf(SavedAnalysisValidationError);
    await expect(
      createSavedAnalysis(database.db, owner, {
        name: 'a'.repeat(201),
        analysisTargetId: targetId,
      }),
    ).rejects.toThrow('Analysis name must not exceed 200 characters.');
  });

  it('rejects targets without a usable default name or failed inserts', async () => {
    const database = createDatabase();
    vi.mocked(requireOwnedTarget).mockResolvedValue({
      ...target,
      entityName: '   ',
    });

    await expect(
      createSavedAnalysis(database.db, owner, { analysisTargetId: targetId }),
    ).rejects.toBeInstanceOf(SavedAnalysisValidationError);

    vi.mocked(requireOwnedTarget).mockResolvedValue(target);
    database.returning.mockResolvedValueOnce([]);
    await expect(
      createSavedAnalysis(database.db, owner, { analysisTargetId: targetId }),
    ).rejects.toThrow('Failed to create saved analysis.');
  });

  it('lists owned records and requires an analysis to belong to the owner', async () => {
    const database = createDatabase();

    await expect(
      listSavedAnalysesForOwner(database.db, owner),
    ).resolves.toEqual([analysis]);
    expect(database.orderBy).toHaveBeenCalledOnce();

    await expect(
      requireSavedAnalysisForOwner(database.db, owner, analysisId),
    ).resolves.toEqual(analysis);
    expect(database.limit).toHaveBeenCalledWith(1);

    database.limit.mockResolvedValueOnce([]);
    await expect(
      requireSavedAnalysisForOwner(database.db, owner, analysisId),
    ).rejects.toBeInstanceOf(SavedAnalysisAccessError);
  });

  it('renames only the display name for the authenticated owner', async () => {
    const database = createDatabase();

    await expect(
      renameSavedAnalysisForOwner(database.db, owner, analysisId, {
        name: '  Updated cafe name  ',
      }),
    ).resolves.toMatchObject({
      name: 'Updated cafe name',
      sourceUrl: analysis.sourceUrl,
      analysisTargetId: analysis.analysisTargetId,
    });

    expect(database.limit).toHaveBeenCalledWith(1);
    expect(database.set).toHaveBeenCalledWith({ name: 'Updated cafe name' });
    expect(database.updateWhere).toHaveBeenCalledOnce();
    expect(database.updateReturning).toHaveBeenCalledOnce();
  });

  it('rejects unusable names and analyses not owned by the user', async () => {
    const database = createDatabase();

    await expect(
      renameSavedAnalysisForOwner(database.db, owner, analysisId, {
        name: '',
      }),
    ).rejects.toBeInstanceOf(SavedAnalysisValidationError);
    await expect(
      renameSavedAnalysisForOwner(database.db, owner, analysisId, {
        name: '   ',
      }),
    ).rejects.toBeInstanceOf(SavedAnalysisValidationError);
    await expect(
      renameSavedAnalysisForOwner(database.db, owner, analysisId, {
        name: 'a'.repeat(201),
      }),
    ).rejects.toThrow('Analysis name must not exceed 200 characters.');

    database.limit.mockResolvedValueOnce([]);
    await expect(
      renameSavedAnalysisForOwner(database.db, owner, analysisId, {
        name: 'Unauthorized rename',
      }),
    ).rejects.toBeInstanceOf(SavedAnalysisAccessError);
    expect(database.update).not.toHaveBeenCalled();
  });
});
