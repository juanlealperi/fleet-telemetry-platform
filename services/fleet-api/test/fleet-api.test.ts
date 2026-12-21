import type { Alert, ChatRequest, ChatResponse, CriticalZone, FleetStats, PositionPoint, VehicleState } from '@fleet/contracts';
import { CircuitBreaker } from '@fleet/resilience';
import { createLogger } from '@fleet/service-kit';
import { describe, expect, it } from 'vitest';
import { FleetQueries } from '../src/application/fleet-queries.js';
import type { AlertQuery, FleetReadModel } from '../src/application/ports.js';
import { RealtimeHub } from '../src/application/realtime-hub.js';
import { toVehicleView } from '../src/domain/vehicle-view.js';
import {
  HttpAssistantGateway,
  isAssistantFailure,
  ResilientAssistantGateway,
  UpstreamHttpError,
} from '../src/infrastructure/http-assistant-gateway.js';
import { buildHttpServer } from '../src/infrastructure/http-server.js';

const NOW = new Date('2026-12-18T12:00:00Z');

const state = (id: string, overrides: Partial<VehicleState> = {}): VehicleState => ({
  vehicleId: id,
  driverId: null,
  lat: 4.6,
  lng: -74.1,
  speedKmh: 0,
  headingDeg: null,
  batteryPct: 80,
  motion: 'stopped',
  stoppedSince: '2026-12-18T11:30:00Z',
  zoneIds: ['Z1'],
  stopAlertRaised: true,
  lastEventId: '0f8fad5b-d9cb-469f-a165-70867728950e',
  lastSeenAt: '2026-12-18T11:59:00Z',
  updatedAt: '2026-12-18T11:59:00Z',
  ...overrides,
});

class FakeReadModel implements FleetReadModel {
  constructor(private readonly states: VehicleState[]) {}
  listVehicleStates = async () => this.states;
  getVehicleState = async (id: string) => this.states.find((s) => s.vehicleId === id) ?? null;
  listAlerts = async (_q: AlertQuery): Promise<Alert[]> => [];
  listZones = async (): Promise<CriticalZone[]> => [];
  getTrack = async (): Promise<PositionPoint[]> => [];
  stats = async (): Promise<FleetStats> => ({ positionsStored: 0, distinctEvents: 0, vehicles: 0, alerts: 0 });
}

describe('toVehicleView', () => {
  it('deriva offline y minutos detenido al momento de la consulta', () => {
    const v = toVehicleView(state('A', { lastSeenAt: '2026-12-18T11:50:00Z' }), NOW, 5 * 60_000);
    expect(v.status).toBe('offline');
    expect(v.stoppedMinutes).toBe(30);
    expect(v.minutesSinceLastSeen).toBe(10);
  });
});

describe('FleetQueries', () => {
  const queries = new FleetQueries(
    new FakeReadModel([
      state('STOP-IN-ZONE'),
      state('STOP-NO-ZONE', { zoneIds: [] }),
      state('MOVING', { motion: 'moving', stoppedSince: null, speedKmh: 50 }),
      state('SHORT-STOP', { stoppedSince: '2026-12-18T11:55:00Z' }),
    ]),
    5 * 60_000,
    () => NOW,
  );

  it('responde "detenidos > 20 min en zonas críticas"', async () => {
    const result = await queries.listVehicles({ minStoppedMinutes: 20, inCriticalZone: true });
    expect(result.map((v) => v.vehicleId)).toEqual(['STOP-IN-ZONE']);
  });

  it('resume la flota por estado', async () => {
    expect(await queries.summary()).toMatchObject({ total: 4, moving: 1, stopped: 3, inCriticalZones: 3 });
  });
});

describe('RealtimeHub', () => {
  it('coalesce: emite solo el último estado por vehículo', () => {
    const hub = new RealtimeHub((s) => toVehicleView(s, NOW, 300_000));
    const events: unknown[] = [];
    hub.subscribe((e) => events.push(e));
    hub.onVehicleState(state('A', { lastSeenAt: '2026-12-18T11:58:00Z', lat: 1 }));
    hub.onVehicleState(state('A', { lastSeenAt: '2026-12-18T11:59:00Z', lat: 2 }));
    hub.onVehicleState(state('B'));
    hub.flush();
    expect(events).toHaveLength(1);
    const batch = events[0] as { type: string; vehicles: VehicleState[] };
    expect(batch.type).toBe('vehicles');
    expect(batch.vehicles.find((v) => v.vehicleId === 'A')?.lat).toBe(2);
  });
});

describe('ResilientAssistantGateway', () => {
  const logger = createLogger('test', 'silent');

  class FailingGateway extends HttpAssistantGateway {
    calls = 0;
    constructor(private readonly error: Error) {
      super('http://unused');
    }
    override async chat(_req: ChatRequest): Promise<ChatResponse> {
      this.calls++;
      throw this.error;
    }
  }

  it('sirve un fallback degradado y abre el circuito ante fallos del agente', async () => {
    const inner = new FailingGateway(new UpstreamHttpError(503, 'down'));
    const breaker = new CircuitBreaker({ name: 'ai', minimumRequests: 2, isFailure: isAssistantFailure });
    const gw = new ResilientAssistantGateway(inner, breaker, logger);
    const req = { message: 'hola', history: [] };

    expect((await gw.chat(req)).degraded).toBe(true);
    await gw.chat(req);
    expect(breaker.state).toBe('OPEN');
    const third = await gw.chat(req);
    expect(third.provider).toBe('fallback');
    expect(inner.calls).toBe(2); // con el circuito abierto ya no se llama al agente
  });

  it('propaga 4xx sin abrir el circuito', async () => {
    const breaker = new CircuitBreaker({ name: 'ai', minimumRequests: 1, isFailure: isAssistantFailure });
    const gw = new ResilientAssistantGateway(new FailingGateway(new UpstreamHttpError(400, 'bad')), breaker, logger);
    await expect(gw.chat({ message: 'x', history: [] })).rejects.toBeInstanceOf(UpstreamHttpError);
    expect(breaker.state).toBe('CLOSED');
  });
});

describe('HTTP', () => {
  it('GET /v1/vehicles filtra por query string', async () => {
    const queries = new FleetQueries(new FakeReadModel([state('A'), state('B', { zoneIds: [] })]), 300_000, () => NOW);
    const app = buildHttpServer({
      queries,
      hub: new RealtimeHub(queries.toView),
      assistant: { chat: async () => ({ answer: '', provider: 'mock', toolCalls: [], degraded: false }) },
      corsOrigins: ['http://localhost:3000'],
      logger: createLogger('test', 'silent'),
      readiness: () => ({ ready: true, details: {} }),
    });
    const res = await app.inject({ method: 'GET', url: '/v1/vehicles?inCriticalZone=true&minStoppedMinutes=20' });
    expect(res.statusCode).toBe(200);
    expect(res.json().map((v: VehicleState) => v.vehicleId)).toEqual(['A']);
    const bad = await app.inject({ method: 'GET', url: '/v1/vehicles?status=flying' });
    expect(bad.statusCode).toBe(400);
  });
});
