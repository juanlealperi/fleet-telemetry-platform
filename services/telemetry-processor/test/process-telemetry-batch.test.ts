import { randomUUID } from 'node:crypto';
import type { Alert, TelemetryRecord, VehicleState } from '@fleet/contracts';
import { describe, expect, it } from 'vitest';
import type { FleetEventPublisher, TransactionalStores, UnitOfWork } from '../src/application/ports.js';
import { ProcessTelemetryBatchUseCase } from '../src/application/process-telemetry-batch.js';
import { deterministicAlertId } from '../src/infrastructure/deterministic-id.js';

/** Fake transaccional en memoria: copia el estado al iniciar y solo lo confirma si no hay error. */
class InMemoryDb implements UnitOfWork {
  positions = new Map<string, TelemetryRecord>();
  states = new Map<string, VehicleState>();
  alerts = new Map<string, Alert>();

  async run<T>(work: (s: TransactionalStores) => Promise<T>): Promise<T> {
    const positions = new Map(this.positions);
    const states = new Map(this.states);
    const alerts = new Map(this.alerts);
    const result = await work({
      positions: {
        insertIgnoringDuplicates: async (records) => {
          const inserted = new Set<string>();
          for (const r of records) {
            if (positions.has(r.eventId)) continue;
            positions.set(r.eventId, r);
            inserted.add(r.eventId);
          }
          return inserted;
        },
      },
      states: {
        findByVehicleIds: async (ids) => new Map(ids.filter((id) => states.has(id)).map((id) => [id, states.get(id)!])),
        upsertMany: async (list) => list.forEach((s) => states.set(s.vehicleId, s)),
      },
      alerts: { insertMany: async (list) => list.forEach((a) => alerts.set(a.alertId, a)) },
    });
    this.positions = positions;
    this.states = states;
    this.alerts = alerts;
    return result;
  }
}

class RecordingPublisher implements FleetEventPublisher {
  states: VehicleState[] = [];
  alerts: Alert[] = [];
  failNext = false;
  async publish(states: VehicleState[], alerts: Alert[]) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('kafka down');
    }
    this.states.push(...states);
    this.alerts.push(...alerts);
  }
}

const zone = { zoneId: 'Z1', name: 'Puerto', center: { lat: 4.6, lng: -74.1 }, radiusM: 500 };
const rules = { stopSpeedKmh: 3, stopRadiusM: 25, stoppedAlertMinutes: 20, speedLimitKmh: 90 };

const rec = (vehicleId: string, minute: number): TelemetryRecord => ({
  schemaVersion: 1,
  eventId: randomUUID(),
  vehicleId,
  deviceId: 'dev',
  recordedAt: new Date(Date.UTC(2026, 11, 18, 10, minute)).toISOString(),
  receivedAt: '2026-12-18T12:00:00.000Z',
  lat: 4.6,
  lng: -74.1,
  speedKmh: 0,
});

function setup() {
  const db = new InMemoryDb();
  const publisher = new RecordingPublisher();
  const useCase = new ProcessTelemetryBatchUseCase(
    db,
    { getZones: async () => [zone] },
    publisher,
    rules,
    deterministicAlertId,
  );
  return { db, publisher, useCase };
}

describe('ProcessTelemetryBatchUseCase', () => {
  it('procesa un backlog offline desordenado y genera la alerta de zona crítica', async () => {
    const { db, publisher, useCase } = setup();
    // El móvil sincroniza en bloque al reconectar; el lote llega desordenado.
    const outcome = await useCase.execute([rec('A', 25), rec('A', 0), rec('B', 1), rec('A', 10)]);
    expect(outcome).toMatchObject({ inserted: 4, duplicates: 0, stateUpdates: 2, alerts: 1 });
    expect(db.states.get('A')?.lastSeenAt).toContain('10:25');
    expect(publisher.alerts[0]?.type).toBe('STOPPED_IN_CRITICAL_ZONE');
  });

  it('redelivery de Kafka (duplicados) no altera estado ni repite alertas', async () => {
    const { db, publisher, useCase } = setup();
    const batch = [rec('A', 0), rec('A', 21)];
    await useCase.execute(batch);
    const again = await useCase.execute(batch);
    expect(again).toMatchObject({ inserted: 0, duplicates: 2, alerts: 0 });
    expect(db.alerts.size).toBe(1);
    expect(publisher.alerts).toHaveLength(1);
  });

  it('si Kafka falla al publicar hace rollback y el reintento produce la MISMA alerta', async () => {
    const { db, publisher, useCase } = setup();
    const batch = [rec('A', 0), rec('A', 21)];
    publisher.failNext = true;
    await expect(useCase.execute(batch)).rejects.toThrow('kafka down');
    expect(db.positions.size).toBe(0); // rollback

    await useCase.execute(batch);
    expect(db.positions.size).toBe(2);
    expect(publisher.alerts).toHaveLength(1);
    expect(publisher.alerts[0]?.alertId).toBe(deterministicAlertId(batch[1]!.eventId, 'STOPPED_IN_CRITICAL_ZONE'));
  });

  it('deduplica eventos repetidos dentro del mismo lote', async () => {
    const { db, useCase } = setup();
    const r = rec('A', 0);
    const outcome = await useCase.execute([r, r, r]);
    expect(outcome.inserted).toBe(1);
    expect(db.positions.size).toBe(1);
  });
});
