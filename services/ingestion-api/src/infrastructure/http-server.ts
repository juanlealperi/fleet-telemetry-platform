import { timingSafeEqual } from 'node:crypto';
import { TelemetryBatchEnvelopeSchema } from '@fleet/contracts';
import Fastify, { LogController } from 'fastify';
import type { Logger } from '@fleet/service-kit';
import type { IngestBatchUseCase } from '../application/ingest-batch.js';
import { PublisherUnavailableError } from '../application/ports.js';

export interface Readiness {
  ready: boolean;
  details: Record<string, unknown>;
}

export interface HttpServerDeps {
  ingest: IngestBatchUseCase;
  deviceApiKey: string;
  readiness: () => Readiness;
  logger: Logger;
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function buildHttpServer(deps: HttpServerDeps) {
  const app = Fastify({
    loggerInstance: deps.logger,
    bodyLimit: 1024 * 1024,
    // A miles de req/s el access log por petición se delega al ALB / métricas.
    logController: new LogController({ disableRequestLogging: true }),
  });

  app.setErrorHandler((error: { statusCode?: number; code?: string; message: string }, _req, reply) => {
    const status = error.statusCode && error.statusCode < 500 ? error.statusCode : 500;
    if (status >= 500) deps.logger.error({ err: error }, 'unhandled error');
    return reply.status(status).send({
      error: error.code ?? 'INTERNAL_ERROR',
      message: status >= 500 ? 'Internal server error' : error.message,
    });
  });

  app.get('/health/live', async () => ({ status: 'ok' }));

  app.get('/health/ready', async (_req, reply) => {
    const r = deps.readiness();
    return reply.status(r.ready ? 200 : 503).send({ status: r.ready ? 'ready' : 'degraded', ...r.details });
  });

  app.post('/v1/telemetry/batch', async (req, reply) => {
    const key = req.headers['x-device-key'];
    if (typeof key !== 'string' || !safeEqual(key, deps.deviceApiKey)) {
      return reply.status(401).send({ error: 'UNAUTHORIZED', message: 'Invalid device key' });
    }

    const envelope = TelemetryBatchEnvelopeSchema.safeParse(req.body);
    if (!envelope.success) {
      return reply.status(400).send({
        error: 'INVALID_BATCH',
        message: 'Batch envelope does not match the contract',
        issues: envelope.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }

    try {
      const result = await deps.ingest.execute(envelope.data);
      return reply.status(202).send(result);
    } catch (error) {
      if (error instanceof PublisherUnavailableError) {
        const seconds = Math.max(1, Math.ceil(error.retryAfterMs / 1000));
        deps.logger.warn({ err: error.cause, retryAfterSeconds: seconds }, 'event bus unavailable');
        return reply
          .status(503)
          .header('Retry-After', String(seconds))
          .send({ error: 'EVENT_BUS_UNAVAILABLE', message: 'Retry later; keep events in the outbox' });
      }
      throw error;
    }
  });

  return app;
}
