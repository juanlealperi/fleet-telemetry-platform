import { CircuitBreaker } from '@fleet/resilience';
import { createKafka, createLogger, kafkaSaslFromEnv, registerGracefulShutdown } from '@fleet/service-kit';
import { IngestBatchUseCase } from './application/ingest-batch.js';
import { loadIngestionConfig } from './config.js';
import { CircuitBreakingPublisher } from './infrastructure/circuit-breaking-publisher.js';
import { buildHttpServer } from './infrastructure/http-server.js';
import { KafkaTelemetryPublisher } from './infrastructure/kafka-telemetry-publisher.js';
import { TtlEventCache } from './infrastructure/ttl-event-cache.js';

// Composition root: único lugar donde se instancian adaptadores concretos.
const logger = createLogger('ingestion-api');
const config = loadIngestionConfig();

const kafka = createKafka({
  clientId: 'ingestion-api',
  brokers: config.KAFKA_BROKERS,
  ssl: config.KAFKA_SSL,
  sasl: kafkaSaslFromEnv(),
  logger,
});
const kafkaPublisher = new KafkaTelemetryPublisher(kafka);
const breaker = new CircuitBreaker({
  name: 'kafka-producer',
  callTimeoutMs: 5_000,
  minimumRequests: 10,
  failureRateThreshold: 0.5,
  openStateDurationMs: 10_000,
  onStateChange: (e) => logger.warn(e, 'circuit state changed'),
});
const publisher = new CircuitBreakingPublisher(kafkaPublisher, breaker);
const ingest = new IngestBatchUseCase(publisher, new TtlEventCache(), { now: () => new Date() });

const app = buildHttpServer({
  ingest,
  deviceApiKey: config.INGEST_API_KEY,
  logger,
  readiness: () => {
    const snapshot = breaker.snapshot();
    return { ready: snapshot.state !== 'OPEN', details: { circuits: [snapshot] } };
  },
});

registerGracefulShutdown(logger, [
  { name: 'http', close: () => app.close() },
  { name: 'kafka-producer', close: () => kafkaPublisher.disconnect() },
]);

await kafkaPublisher.connect().catch((err: unknown) => {
  // No abortamos: el breaker y /health/ready reflejan la degradación y la conexión se reintenta.
  logger.error({ err }, 'kafka not reachable at startup; will retry on demand');
});
await app.listen({ port: config.PORT, host: '0.0.0.0' });
