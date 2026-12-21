import Anthropic from '@anthropic-ai/sdk';
import { ChatRequestSchema } from '@fleet/contracts';
import type { Logger } from '@fleet/service-kit';
import Fastify, { LogController } from 'fastify';
import type { FleetAssistant } from '../application/ports.js';

export interface HttpServerDeps {
  assistant: FleetAssistant;
  logger: Logger;
  readiness: () => Record<string, unknown>;
}

export function buildHttpServer({ assistant, logger, readiness }: HttpServerDeps) {
  const app = Fastify({ loggerInstance: logger, logController: new LogController({ disableRequestLogging: true }) });

  app.get('/health/live', async () => ({ status: 'ok' }));
  app.get('/health/ready', async () => ({ status: 'ready', provider: assistant.provider, ...readiness() }));

  app.post('/v1/chat', async (req, reply) => {
    const body = ChatRequestSchema.safeParse(req.body);
    if (!body.success) return reply.status(400).send({ error: 'INVALID_REQUEST', message: body.error.message });

    const started = Date.now();
    try {
      const response = await assistant.answer(body.data);
      logger.info(
        { provider: response.provider, tools: response.toolCalls.map((t) => t.name), ms: Date.now() - started },
        'chat answered',
      );
      return response;
    } catch (error) {
      // Errores del proveedor LLM: se mapean a 503 para que el breaker de fleet-api los contabilice.
      if (error instanceof Anthropic.RateLimitError) {
        logger.warn({ err: error }, 'LLM rate limited');
        return reply.status(503).header('Retry-After', '10').send({ error: 'LLM_RATE_LIMITED' });
      }
      if (error instanceof Anthropic.AuthenticationError) {
        logger.error('invalid ANTHROPIC_API_KEY');
        return reply.status(503).send({ error: 'LLM_MISCONFIGURED' });
      }
      if (error instanceof Anthropic.APIError) {
        logger.error({ err: error, status: error.status }, 'LLM API error');
        return reply.status(503).send({ error: 'LLM_UNAVAILABLE' });
      }
      logger.error({ err: error }, 'assistant failure');
      return reply.status(503).send({ error: 'ASSISTANT_UNAVAILABLE' });
    }
  });

  return app;
}
