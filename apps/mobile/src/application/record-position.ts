import type { PositionEvent } from '@fleet/contracts';
import { toPositionEvent, type DriverIdentity, type LocationFix } from '../domain/location-fix';
import type { IdGenerator, OutboxRepository } from './ports';

export interface RecordPositionOptions {
  /** Tamaño máximo del outbox (~15 MB con 50k filas): ~70 h offline a 1 punto cada 5 s. */
  maxOutboxRows: number;
  /** Cada cuántas escrituras se aplica la política de capacidad (evita un COUNT por punto). */
  capacityCheckEvery: number;
}

export type RecordResult = { recorded: true; event: PositionEvent } | { recorded: false; reason: string };

/**
 * Caso de uso: registrar una lectura GPS. Escribe PRIMERO en el outbox local (durable) y avisa al
 * motor de sincronización; nunca depende de la red.
 */
export class RecordPositionUseCase {
  private appendsSinceCapacityCheck = 0;
  private readonly listeners = new Set<(event: PositionEvent) => void>();

  constructor(
    private readonly outbox: OutboxRepository,
    private readonly ids: IdGenerator,
    private readonly identity: () => DriverIdentity,
    private readonly options: RecordPositionOptions = { maxOutboxRows: 50_000, capacityCheckEvery: 200 },
  ) {}

  onRecorded(listener: (event: PositionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async execute(fix: LocationFix): Promise<RecordResult> {
    const decision = toPositionEvent(fix, this.identity(), this.ids.uuid());
    if (!decision.ok) return { recorded: false, reason: decision.reason };

    await this.outbox.append(decision.event);

    if (++this.appendsSinceCapacityCheck >= this.options.capacityCheckEvery) {
      this.appendsSinceCapacityCheck = 0;
      await this.outbox.enforceCapacity(this.options.maxOutboxRows);
    }
    this.listeners.forEach((l) => l(decision.event));
    return { recorded: true, event: decision.event };
  }
}
