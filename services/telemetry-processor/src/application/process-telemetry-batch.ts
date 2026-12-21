import type { Alert, TelemetryRecord, VehicleState } from '@fleet/contracts';
import { applyPosition, type MotionRules } from '../domain/vehicle-state-machine.js';
import type { AlertIdFactory, FleetEventPublisher, UnitOfWork, ZoneProvider } from './ports.js';

export interface BatchOutcome {
  received: number;
  inserted: number;
  duplicates: number;
  stateUpdates: number;
  alerts: number;
}

/**
 * Caso de uso: procesar un lote de registros consumidos de Kafka.
 *
 * Garantías:
 * - Idempotencia: la tabla de posiciones decide qué es nuevo; solo lo nuevo muta estado/alertas.
 * - Atomicidad: posiciones + estado + alertas en UNA transacción.
 * - Publicación "antes del commit": si Kafka falla se hace rollback y el lote se reintenta completo.
 *   Si el commit fallara después de publicar, el reproceso republica los mismos estados y alertas con
 *   ids deterministas -> los consumidores (SSE/dashboard) son idempotentes. Alternativa evaluada:
 *   Transactional Outbox + CDC (Debezium) — documentada como siguiente paso.
 */
export class ProcessTelemetryBatchUseCase {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly zones: ZoneProvider,
    private readonly publisher: FleetEventPublisher,
    private readonly rules: MotionRules,
    private readonly alertId: AlertIdFactory,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async execute(batch: TelemetryRecord[]): Promise<BatchOutcome> {
    const records = dedupeByEventId(batch);
    const zones = await this.zones.getZones();

    return this.uow.run(async ({ positions, states, alerts }) => {
      const newIds = await positions.insertIgnoringDuplicates(records);
      const fresh = records
        .filter((r) => newIds.has(r.eventId))
        .sort((a, b) => a.vehicleId.localeCompare(b.vehicleId) || a.recordedAt.localeCompare(b.recordedAt));

      const outcome: BatchOutcome = {
        received: batch.length,
        inserted: fresh.length,
        duplicates: batch.length - fresh.length,
        stateUpdates: 0,
        alerts: 0,
      };
      if (fresh.length === 0) return outcome;

      const current = await states.findByVehicleIds([...new Set(fresh.map((r) => r.vehicleId))]);
      const changed = new Map<string, VehicleState>();
      const raised: Alert[] = [];
      const now = this.now();

      for (const record of fresh) {
        const t = applyPosition(current.get(record.vehicleId) ?? null, record, zones, this.rules, now);
        if (!t.applied) continue;
        current.set(record.vehicleId, t.state);
        changed.set(record.vehicleId, t.state);
        for (const draft of t.alerts) {
          raised.push({ ...draft, alertId: this.alertId(draft.sourceEventId, draft.type) });
        }
      }

      const updatedStates = [...changed.values()];
      await states.upsertMany(updatedStates);
      await alerts.insertMany(raised);
      await this.publisher.publish(updatedStates, raised);

      outcome.stateUpdates = updatedStates.length;
      outcome.alerts = raised.length;
      return outcome;
    });
  }
}

function dedupeByEventId(records: TelemetryRecord[]): TelemetryRecord[] {
  const seen = new Set<string>();
  return records.filter((r) => (seen.has(r.eventId) ? false : (seen.add(r.eventId), true)));
}
