import { CircuitBreaker } from '@fleet/resilience';
import { createKafka, createLogger, kafkaSaslFromEnv, registerGracefulShutdown } from '@fleet/service-kit';
import pg from 'pg';
import { FleetQueries } from './application/fleet-queries.js';
import { RealtimeHub } from './application/realtime-hub.js';
import { loadFleetApiConfig } from './config.js';
import {
  HttpAssistantGateway,
  isAssistantFailure,
  ResilientAssistantGateway,
} from './infrastructure/http-assistant-gateway.js';
import { buildHttpServer } from './infrastructure/http-server.js';
import { KafkaRealtimeBridge } from './infrastructure/kafka-realtime-bridge.js';
import { PgFleetReadModel } from './infrastructure/pg-fleet-read-model.js';

const logger = createLogger('fleet-api');
const config = loadFleetApiConfig();

const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: config.DB_POOL_SIZE });
pool.on('error', (err) => logger.error({ err }, 'idle pg client error'));

const queries = new FleetQueries(new PgFleetReadModel(pool), config.OFFLINE_AFTER_SECONDS * 1000);
const hub = new RealtimeHub(queries.toView);

const assistantBreaker = new CircuitBreaker({
  name: 'ai-agent',
  callTimeoutMs: 60_000, // un loop agéntico con varias herramientas puede tardar
  minimumRequests: 3,
  failureRateThreshold: 0.5,
  openStateDurationMs: 30_000,
  isFailure: isAssistantFailure,
  onStateChange: (e) => logger.warn(e, 'circuit state changed'),
});
const assistant = new ResilientAssistantGateway(new HttpAssistantGateway(config.AI_AGENT_URL), assistantBreaker, logger);

const kafka = createKafka({ clientId: 'fleet-api', brokers: config.KAFKA_BROKERS, ssl: config.KAFKA_SSL, sasl: kafkaSaslFromEnv(), logger });
const bridge = new KafkaRealtimeBridge(kafka, hub, logger);

const app = buildHttpServer({
  queries,
  hub,
  assistant,
  corsOrigins: config.CORS_ORIGINS,
  logger,
  // El estado del breaker del asistente se reporta pero NO marca la instancia como no lista:
  // la funcionalidad principal (mapa/alertas) sigue disponible.
  readiness: () => ({ ready: true, details: { circuits: [assistantBreaker.snapshot()] } }),
});

registerGracefulShutdown(logger, [
  { name: 'http', close: () => app.close() },
  { name: 'realtime-hub', close: () => hub.stop() },
  { name: 'kafka-bridge', close: () => bridge.stop() },
  { name: 'pg-pool', close: () => pool.end() },
]);

hub.start();
await bridge.start();
await app.listen({ port: config.PORT, host: '0.0.0.0' });
