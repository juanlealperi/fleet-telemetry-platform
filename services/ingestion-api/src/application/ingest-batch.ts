import type { BatchIngestResult, TelemetryBatchEnvelope, TelemetryRecord } from '@fleet/contracts';
import { partitionBatch } from '../domain/batch-partition.js';
import type { Clock, RecentEventCache, TelemetryPublisher } from './ports.js';

/**
 * Caso de uso: ingerir un lote de posiciones.
 * 1. Valida evento por evento (aceptación parcial).
 * 2. Descarta duplicados recientes (reintentos del móvil / k6) como optimización.
 * 3. Publica en Kafka; si el bus no está disponible propaga PublisherUnavailableError (-> 503 + Retry-After)
 *    para que el dispositivo conserve los datos en su outbox y reintente.
 */
export class IngestBatchUseCase {
  constructor(
    private readonly publisher: TelemetryPublisher,
    private readonly cache: RecentEventCache,
    private readonly clock: Clock,
  ) {}

  async execute(envelope: TelemetryBatchEnvelope): Promise<BatchIngestResult> {
    const now = this.clock.now();
    const { valid, rejected, inBatchDuplicates } = partitionBatch(envelope.events, now);

    const unseen = this.cache.filterUnseen(valid.map((e) => e.eventId));
    const receivedAt = now.toISOString();
    const records: TelemetryRecord[] = valid
      .filter((e) => unseen.has(e.eventId))
      .map((e) => ({ ...e, schemaVersion: 1, deviceId: envelope.deviceId, receivedAt }));

    if (records.length > 0) {
      await this.publisher.publish(records);
      // Marcar como visto DESPUÉS de publicar: si la publicación falla, el reintento no debe
      // ser descartado como duplicado (eso perdería datos).
      this.cache.markSeen(records.map((r) => r.eventId));
    }

    return {
      batchId: envelope.batchId,
      // Los duplicados también se reportan como aceptados: semántica idempotente para el cliente
      // (ya fueron entregados antes, puede borrarlos de su outbox).
      accepted: valid.map((e) => e.eventId),
      rejected,
      duplicatesDropped: inBatchDuplicates + (valid.length - records.length),
    };
  }
}
