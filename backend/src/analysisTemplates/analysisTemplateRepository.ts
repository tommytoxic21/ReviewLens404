import { and, desc, eq } from 'drizzle-orm';
import type { AuthenticationContext } from '../authentication.js';
import type { Database } from '../db/client.js';
import { analysisTemplates, type AnalysisTemplate } from '../db/schema.js';
import {
  validateTemplateId,
  validateTemplateInput,
} from './analysisTemplateValidation.js';

export class AnalysisTemplateAccessError extends Error {
  readonly statusCode = 404;

  constructor() {
    super('Analysis template was not found.');
    this.name = 'AnalysisTemplateAccessError';
  }
}

function ownedTemplate(context: AuthenticationContext, templateId: string) {
  validateTemplateId(templateId);
  return and(
    eq(analysisTemplates.id, templateId),
    eq(analysisTemplates.ownerId, context.userId),
  );
}

export async function createAnalysisTemplate(
  db: Database,
  context: AuthenticationContext,
  input: unknown,
): Promise<AnalysisTemplate> {
  const values = validateTemplateInput(input);
  const [created] = await db
    .insert(analysisTemplates)
    .values({ ...values, ownerId: context.userId })
    .returning();
  if (!created) throw new Error('Failed to create analysis template.');
  return created;
}

export async function listAnalysisTemplatesForOwner(
  db: Database,
  context: AuthenticationContext,
): Promise<AnalysisTemplate[]> {
  return db
    .select()
    .from(analysisTemplates)
    .where(eq(analysisTemplates.ownerId, context.userId))
    .orderBy(desc(analysisTemplates.createdAt), analysisTemplates.id);
}

export async function requireAnalysisTemplateForOwner(
  db: Database,
  context: AuthenticationContext,
  templateId: string,
): Promise<AnalysisTemplate> {
  const [template] = await db
    .select()
    .from(analysisTemplates)
    .where(ownedTemplate(context, templateId))
    .limit(1);
  if (!template) throw new AnalysisTemplateAccessError();
  return template;
}

export async function updateAnalysisTemplateForOwner(
  db: Database,
  context: AuthenticationContext,
  templateId: string,
  input: unknown,
): Promise<AnalysisTemplate> {
  const values = validateTemplateInput(input, true);
  const [updated] = await db
    .update(analysisTemplates)
    .set({ ...values, updatedAt: new Date() })
    .where(ownedTemplate(context, templateId))
    .returning();
  if (!updated) throw new AnalysisTemplateAccessError();
  return updated;
}

export async function deleteAnalysisTemplateForOwner(
  db: Database,
  context: AuthenticationContext,
  templateId: string,
): Promise<void> {
  const [deleted] = await db
    .delete(analysisTemplates)
    .where(ownedTemplate(context, templateId))
    .returning({ id: analysisTemplates.id });
  if (!deleted) throw new AnalysisTemplateAccessError();
}
