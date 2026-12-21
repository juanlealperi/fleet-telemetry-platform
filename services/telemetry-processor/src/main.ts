import { createKafka, createLogger, kafkaSaslFromEnv, registerGracefulShutdown } from '@fleet/service-kit';
import pg from 'pg';
import { ProcessTelemetryBatchUseCase } from './application/process-telemetry-batch.js';
import { loadProcessorConfig } from './config.js';
import { deterministicAlertId } from './infrastructure/deterministic-id.js';
import { KafkaFleetPublisher } from './infrastructure/kafka-fleet-publisher.js';
import { CachedPgZoneProvider, PgUnitOfWork } from './infrastructure/postgres-stores.js';
import { TelemetryConsumer } from './infrastructure/telemetry-consumer.js';

const logger = createLogger('telemetry-processor');
const config = loadProcessorConfig();

const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: config.DB_POOL_SIZE });
pool.on('error', (err) => logger.error({ err }, 'idle pg client error'));

const kafka = createKafka({ clientId: 'telemetry-processor', brokers: config.KAFKA_BROKERS, ssl: config.KAFKA_SSL, sasl: kafkaSaslFromEnv(), logger });
const publisher = new KafkaFleetPublisher(kafka);

const useCase = new ProcessTelemetryBatchUseCase(
  new PgUnitOfWork(pool),
  new CachedPgZoneProvider(pool),
  publisher,
  {
    stopSpeedKmh: config.STOP_SPEED_KMH,
    stopRadiusM: config.STOP_RADIUS_M,
    stoppedAlertMinutes: config.STOPPED_ALERT_MINUTES,
    speedLimitKmh: config.SPEED_LIMIT_KMH,
  },
  deterministicAlertId,
);
const consumer = new TelemetryConsumer(kafka, useCase, logger);

registerGracefulShutdown(logger, [
  { name: 'kafka-consumer', close: () => consumer.stop() },
  { name: 'kafka-producer', close: () => publisher.disconnect() },
  { name: 'pg-pool', close: () => pool.end() },
]);

await publisher.connect();
await consumer.start();
logger.info('telemetry-processor consuming');
