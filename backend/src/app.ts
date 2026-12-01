import { clerkPlugin, type ClerkFastifyOptions } from '@clerk/fastify';
import Fastify from 'fastify';
import {
  registerApiRoutes,
  RequestValidationError,
  type ApiDependencies,
} from './api/routes.js';
import { AnalysisTargetAccessError } from './analysisTargets/analysisTargetRepository.js';
import { AnalysisTargetValidationError } from './analysisTargets/analysisTargetValidation.js';
import { AnalysisTemplateAccessError } from './analysisTemplates/analysisTemplateRepository.js';
import { AnalysisTemplateValidationError } from './analysisTemplates/analysisTemplateValidation.js';
import { TemplateRunError } from './analysisTemplates/templateRunRepository.js';
import { IngestionError } from './ingestion/ingestionService.js';
import { ReviewQaError } from './qa/qaService.js';
import { ReviewFilterValidationError } from './reviews/reviewFilters.js';
import {
  SavedAnalysisAccessError,
  SavedAnalysisValidationError,
} from './analyses/savedAnalysisRepository.js';

export interface BuildAppOptions {
  clerk?: ClerkFastifyOptions;
  api?: ApiDependencies;
  logger?: boolean;
}

export function buildApp(options: BuildAppOptions = {}) {
  const app = Fastify({ logger: options.logger ?? true });

  app.decorateRequest('authenticationContext', null);
  app.register(clerkPlugin, options.clerk ?? {});

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AnalysisTargetValidationError) {
      return reply.code(error.statusCode).send({
        error: error.message,
        issues: error.issues,
      });
    }

    if (
      error instanceof AnalysisTargetAccessError ||
      error instanceof RequestValidationError ||
      error instanceof ReviewFilterValidationError ||
      error instanceof IngestionError ||
      error instanceof ReviewQaError ||
      error instanceof SavedAnalysisAccessError ||
      error instanceof SavedAnalysisValidationError ||
      error instanceof AnalysisTemplateAccessError ||
      error instanceof AnalysisTemplateValidationError ||
      error instanceof TemplateRunError
    ) {
      return reply.code(error.statusCode).send({ error: error.message });
    }

    request.log.error(error);
    return reply.code(500).send({ error: 'An unexpected error occurred.' });
  });

  app.get('/health', async () => ({ status: 'ok' }));

  if (options.api) {
    app.register(async (api) => registerApiRoutes(api, options.api!), {
      prefix: '/api',
    });
  }

  return app;
}
