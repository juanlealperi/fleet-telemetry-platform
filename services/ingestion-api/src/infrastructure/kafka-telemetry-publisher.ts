import { Topics, type TelemetryRecord } from '@fleet/contracts';
import { CompressionTypes, type Kafka, type Producer } from 'kafkajs';
import type { TelemetryPublisher } from '../application/ports.js';

/**
 * Adaptador Kafka.
 * - key = vehicleId -> todas las posiciones de un vehículo caen en la misma partición (orden garantizado).
 * - Productor idempotente + acks=-1 (all): sin duplicados por reintentos del productor y sin pérdida
 *   si cae el líder de la partición.
 */
export class KafkaTelemetryPublisher implements TelemetryPublisher {
  private readonly producer: Producer;
  private connecting: Promise<void> | null = null;

  constructor(kafka: Kafka) {
    this.producer = kafka.producer({
      idempotent: true,
      maxInFlightRequests: 1,
      allowAutoTopicCreation: false,
      retry: { retries: 3, initialRetryTime: 100 },
    });
  }

  connect(): Promise<void> {
    this.connecting ??= this.producer.connect().catch((error: unknown) => {
      this.connecting = null; // permite reintentar la conexión en la siguiente llamada
      throw error;
    });
    return this.connecting;
  }

  async publish(records: TelemetryRecord[]): Promise<void> {
    await this.connect();
    await this.producer.send({
      topic: Topics.TelemetryPositions,
      acks: -1,
      compression: CompressionTypes.GZIP,
      messages: records.map((r) => ({
        key: r.vehicleId,
        value: JSON.stringify(r),
        timestamp: String(Date.parse(r.recordedAt)),
        headers: { 'schema-version': '1', 'event-id': r.eventId },
      })),
    });
  }

  async disconnect(): Promise<void> {
    await this.producer.disconnect();
  }
}
