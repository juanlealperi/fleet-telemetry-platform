import { randomUUID } from 'node:crypto';
import type { TelemetryRecord } from '@fleet/contracts';
import { CircuitBreaker } from '@fleet/resilience';
import { createLogger } from '@fleet/service-kit';
import { describe, expect, it } from 'vitest';
import { IngestBatchUseCase } from '../src/application/ingest-batch.js';
import type { TelemetryPublisher } from '../src/application/ports.js';
import { CircuitBreakingPublisher } from '../src/infrastructure/circuit-breaking-publisher.js';
import { buildHttpServer } from '../src/infrastructure/http-server.js';
import { TtlEventCache } from '../src/infrastructure/ttl-event-cache.js';

const NOW = new Date('2026-12-18T12:00:00Z');
const clock = { now: () => NOW };

class InMemoryPublisher implements TelemetryPublisher {
  published: TelemetryRecord[] = [];
  failNext = 0;
  async publish(records: TelemetryRecord[]) {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error('broker down');
    }
    this.published.push(...records);
  }
}

const event = (overrides: Record<string, unknown> = {}) => ({
  eventId: randomUUID(),
  vehicleId: 'TRK-001',
  recordedAt: '2026-12-18T11:59:00Z',
  lat: 4.65,
  lng: -74.1,
  speedKmh: 30,
  ...overrides,
});

const envelope = (events: unknown[]) => ({
  batchId: randomUUID(),
  deviceId: 'device-1',
  sentAt: NOW.toISOString(),
  events,
});

describe('IngestBatchUseCase', () => {
  it('acepta parcialmente: publica los válidos y reporta los inválidos', async () => {
    const pub = new InMemoryPublisher();
    const useCase = new IngestBatchUseCase(pub, new TtlEventCache(), clock);
    const good = event();
    const result = await useCase.execute(envelope([good, event({ lat: 999 }), { nope: true }]));

    expect(result.accepted).toEqual([good.eventId]);
    expect(result.rejected).toHaveLength(2);
    expect(pub.published).toHaveLength(1);
    expect(pub.published[0]).toMatchObject({ eventId: good.eventId, deviceId: 'device-1', schemaVersion: 1 });
  });

  it('es idempotente ante reenvío del mismo lote (no republica)', async () => {
    const pub = new InMemoryPublisher();
    const useCase = new IngestBatchUseCase(pub, new TtlEventCache(), clock);
    const batch = envelope([event(), event()]);
    await useCase.execute(batch);
    const second = await useCase.execute(batch);

    expect(pub.published).toHaveLength(2);
    expect(second.accepted).toHaveLength(2); // el cliente puede limpiar su outbox
    expect(second.duplicatesDropped).toBe(2);
  });

  it('NO marca como vistos los eventos si la publicación falla (el reintento debe pasar)', async () => {
    const pub = new InMemoryPublisher();
    pub.failNext = 1;
    const useCase = new IngestBatchUseCase(pub, new TtlEventCache(), clock);
    const batch = envelope([event()]);
    await expect(useCase.execute(batch)).rejects.toThrow('broker down');
    await useCase.execute(batch);
    expect(pub.published).toHaveLength(1);
  });

  it('rechaza timestamps del futuro (reloj del dispositivo desfasado)', async () => {
    const useCase = new IngestBatchUseCase(new InMemoryPublisher(), new TtlEventCache(), clock);
    const result = await useCase.execute(envelope([event({ recordedAt: '2026-12-18T13:00:00Z' })]));
    expect(result.rejected[0]?.reason).toContain('future');
  });
});

describe('HTTP /v1/telemetry/batch', () => {
  const logger = createLogger('test', 'silent');

  function setup(pub: TelemetryPublisher) {
    const breaker = new CircuitBreaker({ name: 'kafka', minimumRequests: 1, openStateDurationMs: 30_000 });
    const useCase = new IngestBatchUseCase(new CircuitBreakingPublisher(pub, breaker), new TtlEventCache(), clock);
    return buildHttpServer({
      ingest: useCase,
      deviceApiKey: 'secret-key-123',
      logger,
      readiness: () => ({ ready: breaker.state !== 'OPEN', details: {} }),
    });
  }

  it('401 sin clave de dispositivo', async () => {
    const app = setup(new InMemoryPublisher());
    const res = await app.inject({ method: 'POST', url: '/v1/telemetry/batch', payload: envelope([event()]) });
    expect(res.statusCode).toBe(401);
  });

  it('400 si el sobre no cumple el contrato', async () => {
    const app = setup(new InMemoryPublisher());
    const res = await app.inject({
      method: 'POST',
      url: '/v1/telemetry/batch',
      headers: { 'x-device-key': 'secret-key-123' },
      payload: { events: [] },
    });
    expect(res.statusCode).toBe(400);
  });

  it('202 con resultado por evento', async () => {
    const app = setup(new InMemoryPublisher());
    const res = await app.inject({
      method: 'POST',
      url: '/v1/telemetry/batch',
      headers: { 'x-device-key': 'secret-key-123' },
      payload: envelope([event()]),
    });
    expect(res.statusCode).toBe(202);
    expect(res.json().accepted).toHaveLength(1);
  });

  it('503 + Retry-After cuando Kafka falla y el breaker se abre', async () => {
    const pub = new InMemoryPublisher();
    pub.failNext = 100;
    const app = setup(pub);
    const send = () =>
      app.inject({
        method: 'POST',
        url: '/v1/telemetry/batch',
        headers: { 'x-device-key': 'secret-key-123' },
        payload: envelope([event()]),
      });
    expect((await send()).statusCode).toBe(503);
    const res = await send(); // breaker ya abierto: falla rápido sin tocar Kafka
    expect(res.statusCode).toBe(503);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(1);
    expect((await app.inject({ method: 'GET', url: '/health/ready' })).statusCode).toBe(503);
  });
});
