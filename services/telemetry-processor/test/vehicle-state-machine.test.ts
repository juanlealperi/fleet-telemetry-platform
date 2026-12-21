import { randomUUID } from 'node:crypto';
import type { CriticalZone, TelemetryRecord, VehicleState } from '@fleet/contracts';
import { describe, expect, it } from 'vitest';
import { applyPosition, type MotionRules } from '../src/domain/vehicle-state-machine.js';
import { uuidV5 } from '../src/infrastructure/deterministic-id.js';

const rules: MotionRules = { stopSpeedKmh: 3, stopRadiusM: 25, stoppedAlertMinutes: 20, speedLimitKmh: 90 };
const zone: CriticalZone = { zoneId: 'Z1', name: 'Puerto', center: { lat: 4.6, lng: -74.1 }, radiusM: 500 };
const NOW = new Date('2026-12-18T12:00:00Z');

const rec = (minute: number, overrides: Partial<TelemetryRecord> = {}): TelemetryRecord => ({
  schemaVersion: 1,
  eventId: randomUUID(),
  vehicleId: 'TRK-1',
  deviceId: 'dev-1',
  recordedAt: new Date(Date.UTC(2026, 11, 18, 10, minute)).toISOString(),
  receivedAt: NOW.toISOString(),
  lat: 4.6,
  lng: -74.1,
  speedKmh: 0,
  ...overrides,
});

function run(records: TelemetryRecord[], zones = [zone]) {
  let state: VehicleState | null = null;
  const alerts = [];
  for (const r of records) {
    const t = applyPosition(state, r, zones, rules, NOW);
    state = t.state;
    alerts.push(...t.alerts);
  }
  return { state: state!, alerts };
}

describe('applyPosition', () => {
  it('alerta UNA sola vez cuando lleva >= 20 min detenido en zona crítica', () => {
    const { state, alerts } = run([rec(0), rec(10), rec(19), rec(20), rec(25), rec(40)]);
    const stopAlerts = alerts.filter((a) => a.type === 'STOPPED_IN_CRITICAL_ZONE');
    expect(stopAlerts).toHaveLength(1);
    expect(stopAlerts[0]?.message).toContain('20 min');
    expect(state.stoppedSince).toBe(rec(0).recordedAt);
    expect(state.stopAlertRaised).toBe(true);
  });

  it('no alerta si se detiene fuera de zonas críticas', () => {
    const { alerts } = run([rec(0, { lat: 5 }), rec(30, { lat: 5 })]);
    expect(alerts).toHaveLength(0);
  });

  it('reinicia el episodio de detención al moverse', () => {
    const { alerts } = run([rec(0), rec(21), rec(22, { speedKmh: 40 }), rec(23), rec(44)]);
    expect(alerts.filter((a) => a.type === 'STOPPED_IN_CRITICAL_ZONE')).toHaveLength(2);
  });

  it('ignora eventos fuera de orden para el estado actual', () => {
    const first = applyPosition(null, rec(10, { lat: 4.7 }), [zone], rules, NOW);
    const late = applyPosition(first.state, rec(5, { lat: 4.8 }), [zone], rules, NOW);
    expect(late.applied).toBe(false);
    expect(late.state.lat).toBe(4.7);
  });

  it('exceso de velocidad es edge-triggered (no spamea)', () => {
    const { alerts } = run([rec(0, { speedKmh: 95 }), rec(1, { speedKmh: 110 }), rec(2, { speedKmh: 60 }), rec(3, { speedKmh: 100 })]);
    expect(alerts.filter((a) => a.type === 'SPEEDING')).toHaveLength(2);
  });

  it('sin velocidad reportada, infiere detención por desplazamiento', () => {
    const { state } = run([rec(0, { speedKmh: undefined }), rec(1, { speedKmh: undefined, lat: 4.60001 })]);
    expect(state.motion).toBe('stopped');
  });
});

describe('uuidV5', () => {
  it('es determinista y con formato v5', () => {
    expect(uuidV5('a')).toBe(uuidV5('a'));
    expect(uuidV5('a')).not.toBe(uuidV5('b'));
    expect(uuidV5('a')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
