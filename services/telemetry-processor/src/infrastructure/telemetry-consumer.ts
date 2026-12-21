import { Topics, TelemetryRecordSchema, type TelemetryRecord } from '@fleet/contracts';
import { computeBackoffMs } from '@fleet/resilience';
import type { Logger } from '@fleet/service-kit';
import type { Consumer, Kafka, KafkaMessage, Producer } from 'kafkajs';
import type { ProcessTelemetryBatchUseCase } from '../application/process-telemetry-batch.js';

const CHUNK_SIZE = 500;

/**
 * Adaptador de entrada (driving adapter) Kafka -> caso de uso.
 * - autoCommit desactivado: el offset se confirma SOLO tras persistir (at-least-once).
 * - Mensajes inválidos -> DLQ con el motivo en headers; nunca se pierden en silencio.
 * - Errores transitorios (DB caída) -> backoff y se relanza: kafkajs re-entrega desde el último offset.
 */
export class TelemetryConsumer {
  private readonly consumer: Consumer;
  private readonly dlqProducer: Producer;
  private consecutiveFailures = 0;

  constructor(
    kafka: Kafka,
    private readonly useCase: ProcessTelemetryBatchUseCase,
    private readonly logger: Logger,
    groupId = 'telemetry-processor',
  ) {
    this.consumer = kafka.consumer({ groupId, maxBytesPerPartition: 1024 * 1024, sessionTimeout: 30_000 });
    this.dlqProducer = kafka.producer({ allowAutoTopicCreation: false });
  }

  async start(): Promise<void> {
    await this.dlqProducer.connect();
    await this.consumer.connect();
    await this.consumer.subscribe({ topic: Topics.TelemetryPositions, fromBeginning: true });
    await this.consumer.run({
      autoCommit: false,
      eachBatchAutoResolve: false,
      partitionsConsumedConcurrently: 3,
      eachBatch: async ({ batch, heartbeat, isRunning, isStale }) => {
        if (!isRunning() || isStale() || batch.messages.length === 0) return;

        const valid: TelemetryRecord[] = [];
        const invalid: { message: KafkaMessage; reason: string }[] = [];
        for (const message of batch.messages) {
          const parsed = parse(message);
          if (parsed.ok) valid.push(parsed.record);
          else invalid.push({ message, reason: parsed.reason });
        }

        try {
          if (invalid.length) await this.sendToDlq(batch.partition, invalid);
          for (let i = 0; i < valid.length; i += CHUNK_SIZE) {
            const outcome = await this.useCase.execute(valid.slice(i, i + CHUNK_SIZE));
            this.logger.debug({ partition: batch.partition, ...outcome }, 'batch processed');
            await heartbeat();
          }
          const next = (BigInt(batch.lastOffset()) + 1n).toString();
          await this.consumer.commitOffsets([{ topic: batch.topic, partition: batch.partition, offset: next }]);
          this.consecutiveFailures = 0;
        } catch (error) {
          const delay = computeBackoffMs(this.consecutiveFailures++, { baseMs: 500, maxMs: 30_000 });
          this.logger.error({ err: error, partition: batch.partition, retryInMs: delay }, 'batch failed; will be redelivered');
          await new Promise((r) => setTimeout(r, delay));
          throw error;
        }
      },
    });
  }

  private async sendToDlq(partition: number, invalid: { message: KafkaMessage; reason: string }[]) {
    this.logger.warn({ count: invalid.length, partition }, 'sending invalid messages to DLQ');
    await this.dlqProducer.send({
      topic: Topics.TelemetryPositionsDlq,
      acks: -1,
      messages: invalid.map(({ message, reason }) => ({
        key: message.key,
        value: message.value,
        headers: {
          'dlq-reason': reason.slice(0, 500),
          'dlq-source-topic': Topics.TelemetryPositions,
          'dlq-source-partition': String(partition),
          'dlq-source-offset': message.offset,
        },
      })),
    });
  }

  async stop(): Promise<void> {
    await this.consumer.disconnect();
    await this.dlqProducer.disconnect();
  }
}

function parse(message: KafkaMessage): { ok: true; record: TelemetryRecord } | { ok: false; reason: string } {
  try {
    const json: unknown = JSON.parse(message.value?.toString('utf8') ?? '');
    const result = TelemetryRecordSchema.safeParse(json);
    return result.success
      ? { ok: true, record: result.data }
      : { ok: false, reason: result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
  } catch {
    return { ok: false, reason: 'invalid JSON' };
  }
}
