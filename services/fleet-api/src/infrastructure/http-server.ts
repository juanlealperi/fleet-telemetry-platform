import cors from '@fastify/cors';
import {
  AlertTypeSchema,
  ChatRequestSchema,
  VehicleIdSchema,
  VehicleStatusSchema,
  type FleetStreamEvent,
} from '@fleet/contracts';
import type { Logger } from '@fleet/service-kit';
import Fastify, { LogController } from 'fastify';
import { z } from 'zod';
import type { FleetQueries } from '../application/fleet-queries.js';
import type { AssistantGateway } from '../application/ports.js';
import type { RealtimeHub } from '../application/realtime-hub.js';
import { UpstreamHttpError } from './http-assistant-gateway.js';

export interface HttpServerDeps {
  queries: FleetQueries;
  hub: RealtimeHub;
  assistant: AssistantGateway;
  corsOrigins: string[];
  readiness: () => { ready: boolean; details: Record<string, unknown> };
  logger: Logger;
}

const VehicleListQuery = z.object({
  status: VehicleStatusSchema.optional(),
  minStoppedMinutes: z.coerce.number().int().min(0).optional(),
  inCriticalZone: z.stringbool().optional(),
  zoneId: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(5_000).default(1_000),
});

const AlertListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(50),
  type: AlertTypeSchema.optional(),
  vehicleId: VehicleIdSchema.optional(),
  sinceMinutes: z.coerce.number().int().min(1).max(10_080).optional(),
});

const TrackQuery = z.object({
  minutes: z.coerce.number().int().min(1).max(1_440).default(60),
  bucketSeconds: z.coerce.number().int().min(5).max(3_600).default(60),
});

const HEARTBEAT_MS = 15_000;

export function buildHttpServer(deps: HttpServerDeps) {
  const { queries, hub, logger } = deps;
  const app = Fastify({
    loggerInstance: logger,
    logController: new LogController({ disableRequestLogging: true }),
  });

  void app.register(cors, { origin: deps.corsOrigins, methods: ['GET', 'POST'] });

  app.setErrorHandler((error: { statusCode?: number; code?: string; message: string; name?: string }, _req, reply) => {
    if (error.name === 'ZodError') {
      return reply.status(400).send({ error: 'INVALID_REQUEST', message: error.message });
    }
    const status = error.statusCode && error.statusCode < 500 ? error.statusCode : 500;
    if (status >= 500) logger.error({ err: error }, 'unhandled error');
    return reply.status(status).send({ error: error.code ?? 'INTERNAL_ERROR', message: status >= 500 ? 'Internal server error' : error.message });
  });

  app.get('/health/live', async () => ({ status: 'ok' }));
  app.get('/health/ready', async (_req, reply) => {
    const r = deps.readiness();
    return reply.status(r.ready ? 200 : 503).send({ status: r.ready ? 'ready' : 'degraded', sseClients: hub.subscribers, ...r.details });
  });

  app.get('/v1/vehicles', async (req) => {
    const { limit, ...filter } = VehicleListQuery.parse(req.query);
    return queries.listVehicles(filter, limit);
  });

  app.get<{ Params: { vehicleId: string } }>('/v1/vehicles/:vehicleId', async (req, reply) => {
    const id = VehicleIdSchema.parse(req.params.vehicleId);
    const vehicle = await queries.getVehicle(id);
    return vehicle ?? reply.status(404).send({ error: 'NOT_FOUND', message: `Vehicle ${id} not found` });
  });

  app.get<{ Params: { vehicleId: string } }>('/v1/vehicles/:vehicleId/track', async (req) => {
    const id = VehicleIdSchema.parse(req.params.vehicleId);
    const { minutes, bucketSeconds } = TrackQuery.parse(req.query);
    const to = new Date();
    return queries.getTrack({ vehicleId: id, from: new Date(to.getTime() - minutes * 60_000), to, bucketSeconds });
  });

  app.get('/v1/alerts', async (req) => queries.listAlerts(AlertListQuery.parse(req.query)));
  app.get('/v1/zones', async () => queries.listZones());
  app.get('/v1/fleet/summary', async () => queries.summary());
  app.get('/v1/stats', async () => queries.stats());

  app.post('/v1/agent/chat', async (req, reply) => {
    const body = ChatRequestSchema.safeParse(req.body);
    if (!body.success) return reply.status(400).send({ error: 'INVALID_REQUEST', message: body.error.message });
    try {
      return await deps.assistant.chat(body.data);
    } catch (error) {
      if (error instanceof UpstreamHttpError) return reply.status(error.status).send(error.body);
      throw error;
    }
  });

  /**
   * SSE: unidireccional servidor->cliente, reconexión automática del navegador, funciona sobre HTTP/2 y
   * a través de ALB/proxies sin upgrades. El chat (cliente->servidor) va por POST.
   */
  app.get('/v1/stream', async (req, reply) => {
    const origin = req.headers.origin;
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      ...(origin && deps.corsOrigins.includes(origin) ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {}),
    });
    res.write('retry: 3000\n\n');

    let congested = false;
    let snapshotSent = false;
    const buffered: FleetStreamEvent[] = [];

    const send = (event: FleetStreamEvent) => {
      // Backpressure: a un cliente lento se le omiten actualizaciones coalescidas de posición (la siguiente
      // las reemplaza), pero nunca alertas.
      if (congested && event.type === 'vehicles') return;
      const ok = res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      if (!ok && !congested) {
        congested = true;
        res.once('drain', () => (congested = false));
      }
    };

    // Suscribirse ANTES de leer el snapshot para no perder eventos en la ventana intermedia.
    const unsubscribe = hub.subscribe((event) => (snapshotSent ? send(event) : buffered.push(event)));
    const heartbeat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
    req.raw.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });

    try {
      const [vehicles, alerts] = await Promise.all([queries.listVehicles({}, 5_000), queries.listAlerts({ limit: 50 })]);
      send({ type: 'snapshot', vehicles, alerts });
      snapshotSent = true;
      buffered.splice(0).forEach(send);
    } catch (err) {
      logger.error({ err }, 'failed to build SSE snapshot');
      res.end();
    }
  });

  return app;
}
