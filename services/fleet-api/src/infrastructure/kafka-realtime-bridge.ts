import { randomUUID } from 'node:crypto';
import { AlertSchema, Topics, VehicleStateSchema } from '@fleet/contracts';
import type { Logger } from '@fleet/service-kit';
import type { Consumer, Kafka } from 'kafkajs';
import type { RealtimeHub } from '../application/realtime-hub.js';

/**
 * Puente Kafka -> RealtimeHub. Cada instancia de fleet-api usa un groupId ÚNICO para recibir TODOS
 * los eventos (semántica broadcast), ya que cada una sirve a su propio conjunto de clientes SSE.
 */
export class KafkaRealtimeBridge {
  private readonly consumer: Consumer;

  constructor(
    kafka: Kafka,
    private readonly hub: RealtimeHub,
    private readonly logger: Logger,
  ) {
    this.consumer = kafka.consumer({ groupId: `fleet-api-realtime-${randomUUID()}`, sessionTimeout: 30_000 });
  }

  async start(): Promise<void> {
    await this.consumer.connect();
    await this.consumer.subscribe({ topics: [Topics.VehicleState, Topics.Alerts], fromBeginning: false });
    await this.consumer.run({
      eachMessage: async ({ topic, message }) => {
        try {
          const json: unknown = JSON.parse(message.value?.toString('utf8') ?? 'null');
          if (topic === Topics.VehicleState) {
            const parsed = VehicleStateSchema.safeParse(json);
            if (parsed.success) this.hub.onVehicleState(parsed.data);
            else this.logger.warn({ topic }, 'invalid vehicle state message');
          } else {
            const parsed = AlertSchema.safeParse(json);
            if (parsed.success) this.hub.onAlert(parsed.data);
            else this.logger.warn({ topic }, 'invalid alert message');
          }
        } catch (err) {
          this.logger.warn({ err, topic }, 'unparseable realtime message');
        }
      },
    });
  }

  stop = () => this.consumer.disconnect();
}
