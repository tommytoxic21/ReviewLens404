import { and, desc, eq, sql } from 'drizzle-orm';
import type { AuthenticationContext } from '../authentication.js';
import { requireAnalysisTargetForOwner } from '../analysisTargets/analysisTargetRepository.js';
import type { Database } from '../db/client.js';
import {
  analysisTargets,
  ingestionAttempts,
  reviews,
  savedAnalyses,
  type SavedAnalysis,
} from '../db/schema.js';

export interface CreateSavedAnalysisInput {
  name?: string;
  analysisTargetId: string;
}

export interface RenameSavedAnalysisInput {
  name: string;
}

export interface SaveAsSavedAnalysisInput {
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

export function validateSavedAnalysisName(value: string): string {
  const name = value.trim();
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
  return name;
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
  const name = nameWasSupplied
    ? validateSavedAnalysisName(input.name ?? '')
    : validateSavedAnalysisName(target.entityName);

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
    .orderBy(desc(savedAnalyses.createdAt));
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
  const name = validateSavedAnalysisName(input.name);

  await requireSavedAnalysisForOwner(db, authenticationContext, analysisId);
  const [renamed] = await db
    .update(savedAnalyses)
    .set({ name })
    .where(eq(savedAnalyses.id, analysisId))
    .returning();

  if (!renamed) throw new SavedAnalysisAccessError();
  return renamed;
}

export async function saveAsSavedAnalysisForOwner(
  db: Database,
  authenticationContext: AuthenticationContext,
  analysisId: string,
  input: SaveAsSavedAnalysisInput,
): Promise<SavedAnalysis> {
  const name = validateSavedAnalysisName(input.name);
  const source = await requireSavedAnalysisForOwner(
    db,
    authenticationContext,
    analysisId,
  );
  await requireAnalysisTargetForOwner(
    db,
    authenticationContext,
    source.analysisTargetId,
  );

  return db.transaction(async (tx) => {
    const [sourceAnalysis] = await tx
      .select()
      .from(savedAnalyses)
      .where(
        and(
          eq(savedAnalyses.id, analysisId),
          eq(savedAnalyses.ownerId, authenticationContext.userId),
        ),
      )
      .limit(1)
      .for('update');

    if (!sourceAnalysis) throw new SavedAnalysisAccessError();

    const [sourceTarget] = await tx
      .select()
      .from(analysisTargets)
      .where(
        and(
          eq(analysisTargets.id, sourceAnalysis.analysisTargetId),
          eq(analysisTargets.ownerId, authenticationContext.userId),
        ),
      )
      .limit(1)
      .for('update');

    if (!sourceTarget) throw new SavedAnalysisAccessError();

    const [copyTarget] = await tx
      .insert(analysisTargets)
      .values({
        ownerId: authenticationContext.userId,
        entityName: sourceTarget.entityName,
        platform: sourceTarget.platform,
        sourceUrl: sourceAnalysis.sourceUrl,
      })
      .returning();

    if (!copyTarget) throw new Error('Failed to copy analysis target.');

    await tx.insert(reviews).select(
      tx
        .select({
          id: sql<string>`gen_random_uuid()`.as('id'),
          analysisTargetId: sql<string>`${copyTarget.id}::uuid`.as(
            'analysis_target_id',
          ),
          text: reviews.text,
          rating: reviews.rating,
          sourceReviewId: reviews.sourceReviewId,
          reviewerName: reviews.reviewerName,
          reviewDate: reviews.reviewDate,
          reviewUrl: reviews.reviewUrl,
          sourceMetadata: reviews.sourceMetadata,
          createdAt: reviews.createdAt,
        })
        .from(reviews)
        .where(eq(reviews.analysisTargetId, sourceTarget.id)),
    );

    await tx.insert(ingestionAttempts).select(
      tx
        .select({
          id: sql<string>`gen_random_uuid()`.as('id'),
          analysisTargetId: sql<string>`${copyTarget.id}::uuid`.as(
            'analysis_target_id',
          ),
          status: ingestionAttempts.status,
          receivedCount: ingestionAttempts.receivedCount,
          savedCount: ingestionAttempts.savedCount,
          rejectedCount: ingestionAttempts.rejectedCount,
          errorMessage: ingestionAttempts.errorMessage,
          startedAt: ingestionAttempts.startedAt,
          completedAt: ingestionAttempts.completedAt,
        })
        .from(ingestionAttempts)
        .where(eq(ingestionAttempts.analysisTargetId, sourceTarget.id)),
    );

    // Save As starts with empty Q&A history; add history-copying here if it is persisted later.
    const [copy] = await tx
      .insert(savedAnalyses)
      .values({
        ownerId: authenticationContext.userId,
        name,
        sourceUrl: sourceAnalysis.sourceUrl,
        analysisTargetId: copyTarget.id,
      })
      .returning();

    if (!copy) throw new Error('Failed to create saved analysis copy.');
    return copy;
  });
}
