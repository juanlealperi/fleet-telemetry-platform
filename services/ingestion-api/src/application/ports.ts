import type { TelemetryRecord } from '@fleet/contracts';

/** Publica registros de telemetría en el bus de eventos. */
export interface TelemetryPublisher {
  publish(records: TelemetryRecord[]): Promise<void>;
}

/**
 * Filtro de duplicados de "camino rápido" (optimización). NO es la garantía de idempotencia:
 * esa la da la restricción UNIQUE en TimescaleDB aguas abajo.
 */
export interface RecentEventCache {
  /** Devuelve los ids que NO se han visto recientemente. */
  filterUnseen(eventIds: string[]): Set<string>;
  /** Marca ids como vistos. Debe llamarse SOLO después de publicar con éxito. */
  markSeen(eventIds: string[]): void;
}

export interface Clock {
  now(): Date;
}

/** La dependencia de publicación no está disponible (breaker abierto / Kafka caído). */
export class PublisherUnavailableError extends Error {
  override readonly name = 'PublisherUnavailableError';
  constructor(
    readonly retryAfterMs: number,
    options?: { cause?: unknown },
  ) {
    super('Event bus unavailable', options);
  }
}
