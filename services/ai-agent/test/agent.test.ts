import type { Alert, CriticalZone, VehicleView } from '@fleet/contracts';
import { describe, expect, it } from 'vitest';
import { findVehiclesTool } from '../src/application/fleet-tools.js';
import type { FleetDataSource, VehicleSearch } from '../src/application/ports.js';
import { parseIntent } from '../src/domain/intent.js';
import { RuleBasedFleetAssistant } from '../src/infrastructure/rule-based-fleet-assistant.js';

const vehicle = (id: string, stoppedMinutes: number, zoneIds: string[]): VehicleView => ({
  vehicleId: id,
  driverId: null,
  lat: 4.6,
  lng: -74.1,
  speedKmh: 0,
  headingDeg: null,
  batteryPct: 90,
  motion: 'stopped',
  stoppedSince: '2026-12-18T11:00:00Z',
  zoneIds,
  stopAlertRaised: false,
  lastEventId: '0f8fad5b-d9cb-469f-a165-70867728950e',
  lastSeenAt: '2026-12-18T11:59:00Z',
  updatedAt: '2026-12-18T11:59:00Z',
  status: 'stopped',
  stoppedMinutes,
  minutesSinceLastSeen: 1,
});

class FakeDataSource implements FleetDataSource {
  lastSearch: VehicleSearch | null = null;
  async findVehicles(search: VehicleSearch) {
    this.lastSearch = search;
    return [vehicle('TRK-001', 35, ['Z1']), vehicle('TRK-002', 22, ['Z2'])];
  }
  async getVehicle() {
    return vehicle('TRK-001', 35, ['Z1']);
  }
  async listZones(): Promise<CriticalZone[]> {
    return [{ zoneId: 'Z1', name: 'Puerto Seco', center: { lat: 4.6, lng: -74.1 }, radiusM: 400 }];
  }
  async listAlerts(): Promise<Alert[]> {
    return [];
  }
  async summary() {
    return { total: 2, moving: 0, stopped: 2, offline: 0, inCriticalZones: 2, alertsLastHour: 1 };
  }
}

describe('parseIntent', () => {
  it('entiende la pregunta de ejemplo de la prueba', () => {
    expect(parseIntent('¿Qué vehículos llevan detenidos más de 20 minutos en zonas críticas?')).toEqual({
      kind: 'stopped',
      minMinutes: 20,
      criticalOnly: true,
    });
  });

  it('detecta un id de vehículo y horas', () => {
    expect(parseIntent('¿dónde está trk-007?')).toEqual({ kind: 'vehicle', vehicleId: 'TRK-007' });
    expect(parseIntent('parados más de 2 horas')).toMatchObject({ kind: 'stopped', minMinutes: 120 });
  });
});

describe('RuleBasedFleetAssistant', () => {
  it('usa la herramienta find_vehicles con los filtros correctos', async () => {
    const data = new FakeDataSource();
    const assistant = new RuleBasedFleetAssistant(data);
    const res = await assistant.answer({
      message: '¿Qué vehículos llevan detenidos más de 20 minutos en zonas críticas?',
      history: [],
    });
    expect(data.lastSearch).toMatchObject({ status: 'stopped', minStoppedMinutes: 20, inCriticalZone: true });
    expect(res.toolCalls.map((t) => t.name)).toEqual(['list_critical_zones', 'find_vehicles']);
    expect(res.answer).toContain('TRK-001');
    expect(res.answer).toContain('Puerto Seco');
  });
});

describe('fleet tools', () => {
  it('rechaza input fuera de los límites (el input del LLM no es confiable)', () => {
    expect(findVehiclesTool.inputSchema.safeParse({ limit: 10_000 }).success).toBe(false);
    expect(findVehiclesTool.inputSchema.safeParse({ status: 'DROP TABLE' }).success).toBe(false);
  });
});
