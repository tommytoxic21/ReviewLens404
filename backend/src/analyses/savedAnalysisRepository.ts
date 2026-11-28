import { and, eq } from 'drizzle-orm';
import type { AuthenticationContext } from '../authentication.js';
import type { Database } from '../db/client.js';
import { savedAnalyses, type SavedAnalysis } from '../db/schema.js';
import { requireAnalysisTargetForOwner } from '../analysisTargets/analysisTargetRepository.js';

export interface CreateSavedAnalysisInput {
  name?: string;
  analysisTargetId: string;
}

export interface RenameSavedAnalysisInput {
  name: string;
}

export class SavedAnalysisValidationError extends Error {
  readonly statusCode = 400;

  constructor(message = 'Analysis name is required.') {
    super(message);
    this.name = 'SavedAnalysisValidationError';
  }
}

export class SavedAnalysisAccessError extends Error {
  readonly statusCode = 404;

  constructor() {
    super('Saved analysis was not found.');
    this.name = 'SavedAnalysisAccessError';
  }
}

function validateUuid(value: string): void {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  ) {
    throw new SavedAnalysisValidationError('Analysis target ID is invalid.');
  }
}

export async function createSavedAnalysis(
  db: Database,
  authenticationContext: AuthenticationContext,
  input: CreateSavedAnalysisInput,
): Promise<SavedAnalysis> {
  validateUuid(input.analysisTargetId);
  const target = await requireAnalysisTargetForOwner(
    db,
    authenticationContext,
    input.analysisTargetId,
  );

  const nameWasSupplied = input.name !== undefined && input.name !== null;
  const suppliedName = typeof input.name === 'string' ? input.name.trim() : '';
  if (nameWasSupplied && suppliedName.length === 0) {
    throw new SavedAnalysisValidationError();
  }
  const name = suppliedName || target.entityName.trim();
  if (!name) {
    throw new SavedAnalysisValidationError();
  }
  if (name.length > 200) {
    throw new SavedAnalysisValidationError(
      'Analysis name must not exceed 200 characters.',
    );
  }

  const [created] = await db
    .insert(savedAnalyses)
    .values({
      ownerId: authenticationContext.userId,
      name,
      sourceUrl: target.sourceUrl,
      analysisTargetId: target.id,
    })
    .returning();

  if (!created) throw new Error('Failed to create saved analysis.');
  return created;
}

export async function listSavedAnalysesForOwner(
  db: Database,
  authenticationContext: AuthenticationContext,
): Promise<SavedAnalysis[]> {
  return db
    .select()
    .from(savedAnalyses)
    .where(eq(savedAnalyses.ownerId, authenticationContext.userId))
    .orderBy(savedAnalyses.createdAt);
}

export async function requireSavedAnalysisForOwner(
  db: Database,
  authenticationContext: AuthenticationContext,
  analysisId: string,
): Promise<SavedAnalysis> {
  const [analysis] = await db
    .select()
    .from(savedAnalyses)
    .where(
      and(
        eq(savedAnalyses.id, analysisId),
        eq(savedAnalyses.ownerId, authenticationContext.userId),
      ),
    )
    .limit(1);

  if (!analysis) throw new SavedAnalysisAccessError();
  return analysis;
}

export async function renameSavedAnalysisForOwner(
  db: Database,
  authenticationContext: AuthenticationContext,
  analysisId: string,
  input: RenameSavedAnalysisInput,
): Promise<SavedAnalysis> {
  const name = input.name.trim();
  if (!name) {
    throw new SavedAnalysisValidationError(
      'Analysis name must contain at least one non-whitespace character.',
    );
  }
  if (name.length > 200) {
    throw new SavedAnalysisValidationError(
      'Analysis name must not exceed 200 characters.',
    );
  }

  await requireSavedAnalysisForOwner(db, authenticationContext, analysisId);
  const [renamed] = await db
    .update(savedAnalyses)
    .set({ name })
    .where(eq(savedAnalyses.id, analysisId))
    .returning();

  if (!renamed) throw new SavedAnalysisAccessError();
  return renamed;
}
