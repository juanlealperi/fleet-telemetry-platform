import type { TelemetryRecord } from '@fleet/contracts';
import { CircuitBreaker, CircuitOpenError } from '@fleet/resilience';
import { PublisherUnavailableError, type TelemetryPublisher } from '../application/ports.js';

/**
 * Decorador (patrón Decorator) que protege el publicador con un circuit breaker.
 * Si Kafka está degradado, en vez de acumular miles de peticiones colgadas (agotando sockets y
 * memoria), fallamos rápido con 503 + Retry-After. El móvil conserva los datos en su outbox.
 */
export class CircuitBreakingPublisher implements TelemetryPublisher {
  constructor(
    private readonly inner: TelemetryPublisher,
    readonly breaker: CircuitBreaker,
  ) {}

  async publish(records: TelemetryRecord[]): Promise<void> {
    try {
      await this.breaker.execute(() => this.inner.publish(records));
    } catch (error) {
      // Breaker abierto: sugerimos esperar lo que falta del cooldown. Timeout o error del broker:
      // reintento corto (el breaker contabiliza el fallo y abrirá si se repite).
      const retryAfterMs = error instanceof CircuitOpenError ? error.retryAfterMs : 1_000;
      throw new PublisherUnavailableError(retryAfterMs, { cause: error });
    }
  }
}
