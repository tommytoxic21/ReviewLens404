import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthenticationContext } from '../authentication.js';
import { requireAuthentication } from '../authentication.js';
import {
  createAnalysisTarget,
  deleteAnalysisTargetForOwner,
  listAnalysisTargetsForOwner,
  requireAnalysisTargetForOwner,
  type CreateAnalysisTargetInput,
} from '../analysisTargets/analysisTargetRepository.js';
import type { Database } from '../db/client.js';
import { executeAnalysisTemplate } from '../analysisTemplates/templateExecutionService.js';
import {
  stageTemplateRun,
  saveTemplateRun,
  listSavedTemplateRuns,
  getSavedTemplateRun,
  deleteSavedTemplateRun,
} from '../analysisTemplates/templateRunRepository.js';
import type { AnalysisTemplate, Review } from '../db/schema.js';
import {
  createAnalysisTemplate,
  deleteAnalysisTemplateForOwner,
  listAnalysisTemplatesForOwner,
  requireAnalysisTemplateForOwner,
  updateAnalysisTemplateForOwner,
} from '../analysisTemplates/analysisTemplateRepository.js';
import { getLatestIngestionAttemptForOwnedTarget } from '../ingestion/ingestionRepository.js';
import { ingestReviewsForOwnedTarget } from '../ingestion/ingestionService.js';
import {
  getReviewPreviewForOwnedTarget,
  listReviewsForOwnedTarget,
} from '../reviews/reviewRepository.js';
import type { ReviewSource } from '../reviews/reviewSource.js';
import { parseReviewFilters } from '../reviews/reviewFilters.js';
import { registerReviewQaRoutes } from '../qa/qaRoutes.js';
import type { ReviewQaModel } from '../qa/openAiReviewQa.js';
import {
  createSavedAnalysis,
  listSavedAnalysesForOwner,
  renameSavedAnalysisForOwner,
  requireSavedAnalysisForOwner,
  saveAsSavedAnalysisForOwner,
  type CreateSavedAnalysisInput,
} from '../analyses/savedAnalysisRepository.js';

interface TargetParameters {
  targetId: string;
}

interface AnalysisParameters {
  analysisId: string;
}

interface TemplateParameters {
  templateId: string;
}

function templateResponse(template: AnalysisTemplate) {
  return {
    id: template.id,
    name: template.name,
    questions: template.questions,
    createdAt: template.createdAt,
    updatedAt: template.updatedAt,
  };
}

export class RequestValidationError extends Error {
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = 'RequestValidationError';
  }
}

export interface ApiDependencies {
  database: Database;
  reviewSource: ReviewSource;
  qaModel?: ReviewQaModel;
}

function authenticationContext(request: FastifyRequest): AuthenticationContext {
  if (!request.authenticationContext) {
    throw new Error('Authenticated request context is unavailable.');
  }

  return request.authenticationContext;
}

function validateTargetId(value: string): string {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  ) {
    throw new RequestValidationError('Analysis target ID is invalid.');
  }

  return value;
}

function targetResponse(target: {
  id: string;
  entityName: string;
  platform: string;
  sourceUrl: string;
  createdAt: Date;
}) {
  return {
    id: target.id,
    entityName: target.entityName,
    platform: target.platform,
    sourceUrl: target.sourceUrl,
    createdAt: target.createdAt,
  };
}

function reviewResponse(review: Review) {
  return {
    id: review.id,
    analysisTargetId: review.analysisTargetId,
    sourceReviewId: review.sourceReviewId,
    reviewText: review.text,
    rating: review.rating,
    reviewerName: review.reviewerName,
    reviewedAt: review.reviewDate,
    reviewUrl: review.reviewUrl,
    sourceMetadata: review.sourceMetadata,
    createdAt: review.createdAt,
  };
}

function savedAnalysisResponse(analysis: {
  id: string;
  name: string;
  ownerId: string;
  sourceUrl: string;
  analysisTargetId: string;
  createdAt: Date;
}) {
  return {
    id: analysis.id,
    name: analysis.name,
    ownerId: analysis.ownerId,
    sourceUrl: analysis.sourceUrl,
    analysisTargetId: analysis.analysisTargetId,
    createdAt: analysis.createdAt,
  };
}

export async function registerApiRoutes(
  app: FastifyInstance,
  dependencies: ApiDependencies,
) {
  const { database, reviewSource } = dependencies;

  app.addHook('preHandler', requireAuthentication);
  registerReviewQaRoutes(app, { database, model: dependencies.qaModel });

  app.post<{ Params: TargetParameters; Body: unknown }>(
    '/analysis-targets/:targetId/template-executions',
    async (request) => {
      const targetId = validateTargetId(request.params.targetId);
      const body = request.body;
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        Object.keys(body).some((key) => key !== 'templateId') ||
        !('templateId' in body) ||
        typeof body.templateId !== 'string'
      ) {
        throw new RequestValidationError(
          'Only a templateId string must be provided.',
        );
      }
      const execution = await executeAnalysisTemplate(
        database,
        authenticationContext(request),
        body.templateId,
        targetId,
        dependencies.qaModel,
      );
      await stageTemplateRun(
        database,
        authenticationContext(request),
        execution,
      );
      return { execution };
    },
  );

  app.post<{ Params: TargetParameters; Body: unknown }>(
    '/analysis-targets/:targetId/template-runs',
    async (request) => {
      const targetId = validateTargetId(request.params.targetId);
      const body = request.body;
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        Object.keys(body).some((key) => key !== 'executionId') ||
        !('executionId' in body) ||
        typeof body.executionId !== 'string'
      ) {
        throw new RequestValidationError(
          'Only an executionId string must be provided.',
        );
      }
      return {
        run: await saveTemplateRun(
          database,
          authenticationContext(request),
          targetId,
          body.executionId,
        ),
      };
    },
  );
  app.get<{ Params: TargetParameters }>(
    '/analysis-targets/:targetId/template-runs',
    async (request) => ({
      runs: await listSavedTemplateRuns(
        database,
        authenticationContext(request),
        validateTargetId(request.params.targetId),
      ),
    }),
  );
  app.get<{ Params: TargetParameters & { runId: string } }>(
    '/analysis-targets/:targetId/template-runs/:runId',
    async (request) => ({
      run: await getSavedTemplateRun(
        database,
        authenticationContext(request),
        validateTargetId(request.params.targetId),
        request.params.runId,
      ),
    }),
  );
  app.delete<{ Params: TargetParameters & { runId: string } }>(
    '/analysis-targets/:targetId/template-runs/:runId',
    async (request, reply) => {
      await deleteSavedTemplateRun(
        database,
        authenticationContext(request),
        validateTargetId(request.params.targetId),
        request.params.runId,
      );
      return reply.code(204).send();
    },
  );

  app.post('/analysis-templates', async (request, reply) => {
    const template = await createAnalysisTemplate(
      database,
      authenticationContext(request),
      request.body,
    );
    return reply.code(201).send({ template: templateResponse(template) });
  });

  app.get('/analysis-templates', async (request) => {
    const templates = await listAnalysisTemplatesForOwner(
      database,
      authenticationContext(request),
    );
    return { templates: templates.map(templateResponse) };
  });

  app.get<{ Params: TemplateParameters }>(
    '/analysis-templates/:templateId',
    async (request) => {
      const template = await requireAnalysisTemplateForOwner(
        database,
        authenticationContext(request),
        request.params.templateId,
      );
      return { template: templateResponse(template) };
    },
  );

  app.patch<{ Params: TemplateParameters }>(
    '/analysis-templates/:templateId',
    async (request) => {
      const template = await updateAnalysisTemplateForOwner(
        database,
        authenticationContext(request),
        request.params.templateId,
        request.body,
      );
      return { template: templateResponse(template) };
    },
  );

  app.delete<{ Params: TemplateParameters }>(
    '/analysis-templates/:templateId',
    async (request, reply) => {
      await deleteAnalysisTemplateForOwner(
        database,
        authenticationContext(request),
        request.params.templateId,
      );
      return reply.code(204).send();
    },
  );

  app.get('/analysis-targets', async (request) => {
    const targets = await listAnalysisTargetsForOwner(
      database,
      authenticationContext(request),
    );

    return { targets: targets.map(targetResponse) };
  });

  app.post('/analysis-targets', async (request, reply) => {
    const target = await createAnalysisTarget(
      database,
      authenticationContext(request),
      request.body as CreateAnalysisTargetInput,
    );
    return reply.code(201).send({ target: targetResponse(target) });
  });

  app.get('/analyses', async (request) => {
    const analyses = await listSavedAnalysesForOwner(
      database,
      authenticationContext(request),
    );
    return { analyses: analyses.map(savedAnalysisResponse) };
  });

  app.post('/analyses', async (request, reply) => {
    const body = request.body as Partial<CreateSavedAnalysisInput> | null;
    if (
      body?.name !== undefined &&
      body.name !== null &&
      typeof body.name !== 'string'
    ) {
      throw new RequestValidationError('Analysis name must be a string.');
    }
    const analysisTargetId = body?.analysisTargetId;
    if (typeof analysisTargetId !== 'string' || !analysisTargetId) {
      throw new RequestValidationError('Analysis target ID is required.');
    }
    const analysis = await createSavedAnalysis(
      database,
      authenticationContext(request),
      {
        name: body?.name,
        analysisTargetId,
      },
    );
    return reply.code(201).send({ analysis: savedAnalysisResponse(analysis) });
  });

  app.post<{ Params: AnalysisParameters; Body: unknown }>(
    '/analyses/:analysisId/save-as',
    async (request, reply) => {
      const body = request.body;
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        Object.keys(body).some((key) => key !== 'name') ||
        !('name' in body) ||
        typeof body.name !== 'string'
      ) {
        throw new RequestValidationError(
          'Only a string analysis name can be provided.',
        );
      }

      const analysis = await saveAsSavedAnalysisForOwner(
        database,
        authenticationContext(request),
        request.params.analysisId,
        { name: body.name },
      );
      return reply
        .code(201)
        .send({ analysis: savedAnalysisResponse(analysis) });
    },
  );

  app.get<{ Params: AnalysisParameters }>(
    '/analyses/:analysisId',
    async (request) => {
      const analysis = await requireSavedAnalysisForOwner(
        database,
        authenticationContext(request),
        request.params.analysisId,
      );
      return { analysis: savedAnalysisResponse(analysis) };
    },
  );

  app.get<{ Params: AnalysisParameters }>(
    '/analyses/:analysisId/workspace',
    async (request) => {
      const context = authenticationContext(request);
      const analysis = await requireSavedAnalysisForOwner(
        database,
        context,
        request.params.analysisId,
      );
      const target = await requireAnalysisTargetForOwner(
        database,
        context,
        analysis.analysisTargetId,
      );
      const [reviewPreview, latestIngestion] = await Promise.all([
        getReviewPreviewForOwnedTarget(
          database,
          context,
          analysis.analysisTargetId,
        ),
        getLatestIngestionAttemptForOwnedTarget(
          database,
          context,
          analysis.analysisTargetId,
        ),
      ]);

      // Q&A history is restored separately when persisted history is available.
      return {
        analysis: savedAnalysisResponse(analysis),
        target: targetResponse(target),
        reviews: reviewPreview.reviews.map(reviewResponse),
        reviewCount: reviewPreview.reviewCount,
        averageRating: reviewPreview.averageRating,
        latestIngestion: latestIngestion ?? null,
      };
    },
  );

  app.patch<{ Params: AnalysisParameters; Body: unknown }>(
    '/analyses/:analysisId',
    async (request) => {
      const body = request.body;
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        Object.keys(body).some((key) => key !== 'name') ||
        !('name' in body) ||
        typeof body.name !== 'string'
      ) {
        throw new RequestValidationError(
          'Only a string analysis name can be updated.',
        );
      }

      const analysis = await renameSavedAnalysisForOwner(
        database,
        authenticationContext(request),
        request.params.analysisId,
        { name: body.name },
      );
      return { analysis: savedAnalysisResponse(analysis) };
    },
  );

  app.get<{ Params: TargetParameters }>(
    '/analysis-targets/:targetId',
    async (request) => {
      const targetId = validateTargetId(request.params.targetId);
      const context = authenticationContext(request);
      const target = await requireAnalysisTargetForOwner(
        database,
        context,
        targetId,
      );
      const [targetReviews, latestIngestion] = await Promise.all([
        listReviewsForOwnedTarget(database, context, targetId),
        getLatestIngestionAttemptForOwnedTarget(database, context, targetId),
      ]);

      return {
        target: targetResponse(target),
        reviews: targetReviews.map(reviewResponse),
        latestIngestion: latestIngestion ?? null,
      };
    },
  );

  app.get<{ Params: TargetParameters; Querystring: Record<string, unknown> }>(
    '/analysis-targets/:targetId/reviews',
    async (request) => {
      const targetId = validateTargetId(request.params.targetId);
      const filters = parseReviewFilters(request.query);
      const targetReviews = await listReviewsForOwnedTarget(
        database,
        authenticationContext(request),
        targetId,
        filters,
      );

      return {
        reviews: targetReviews.map(reviewResponse),
        reviewCount: targetReviews.length,
      };
    },
  );

  app.delete<{ Params: TargetParameters }>(
    '/analysis-targets/:targetId',
    async (request, reply) => {
      const targetId = validateTargetId(request.params.targetId);
      const context = authenticationContext(request);
      const deleted = await deleteAnalysisTargetForOwner(
        database,
        context,
        targetId,
      );

      if (!deleted) {
        await requireAnalysisTargetForOwner(database, context, targetId);
      }

      return reply.code(204).send();
    },
  );

  app.post<{ Params: TargetParameters }>(
    '/analysis-targets/:targetId/ingestions',
    async (request, reply) => {
      const result = await ingestReviewsForOwnedTarget(
        database,
        reviewSource,
        authenticationContext(request),
        validateTargetId(request.params.targetId),
      );

      return reply.code(201).send(result);
    },
  );
}
