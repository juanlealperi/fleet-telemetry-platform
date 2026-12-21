import { RecordPositionUseCase } from '../src/application/record-position';
import { backoffDelayMs } from '../src/domain/backoff';
import type { LocationFix } from '../src/domain/location-fix';
import { parseRetryAfterMs } from '../src/infrastructure/http-telemetry-gateway';
import { InMemoryOutbox, sequentialIds } from './fakes';

const fix = (overrides: Partial<LocationFix> = {}): LocationFix => ({
  latitude: 4.6097123456,
  longitude: -74.0817,
  accuracy: 8,
  speed: 10, // m/s
  heading: 90,
  timestamp: Date.parse('2026-12-18T12:00:00Z'),
  ...overrides,
});

const identity = () => ({ vehicleId: 'TRK-900', driverId: 'DRV-900' });

describe('RecordPositionUseCase', () => {
  it('persiste en el outbox ANTES de cualquier envío y normaliza unidades', async () => {
    const outbox = new InMemoryOutbox();
    const useCase = new RecordPositionUseCase(outbox, sequentialIds, identity);
    const result = await useCase.execute(fix());
    expect(result.recorded).toBe(true);
    const [row] = [...outbox.rows.values()];
    expect(row?.event).toMatchObject({ vehicleId: 'TRK-900', speedKmh: 36, lat: 4.609712, recordedAt: '2026-12-18T12:00:00.000Z' });
  });

  it('descarta lecturas con mala precisión (ruido GPS)', async () => {
    const outbox = new InMemoryOutbox();
    const useCase = new RecordPositionUseCase(outbox, sequentialIds, identity);
    const result = await useCase.execute(fix({ accuracy: 500 }));
    expect(result).toMatchObject({ recorded: false });
    expect(outbox.rows.size).toBe(0);
  });

  it('velocidad desconocida (-1 en iOS) no se envía como dato', async () => {
    const outbox = new InMemoryOutbox();
    const useCase = new RecordPositionUseCase(outbox, sequentialIds, identity);
    const result = await useCase.execute(fix({ speed: -1 }));
    expect(result.recorded && result.event.speedKmh).toBeUndefined();
  });

  it('aplica la política de capacidad descartando los puntos más antiguos', async () => {
    const outbox = new InMemoryOutbox();
    const useCase = new RecordPositionUseCase(outbox, sequentialIds, identity, { maxOutboxRows: 3, capacityCheckEvery: 1 });
    for (let i = 0; i < 5; i++) await useCase.execute(fix({ timestamp: Date.parse('2026-12-18T12:00:00Z') + i * 1000 }));
    const kept = [...outbox.rows.values()].map((r) => r.event.recordedAt).sort();
    expect(kept).toEqual(['2026-12-18T12:00:02.000Z', '2026-12-18T12:00:03.000Z', '2026-12-18T12:00:04.000Z']);
  });
});

describe('backoff y Retry-After', () => {
  it('backoff con jitter queda acotado por el techo exponencial y el máximo', () => {
    expect(backoffDelayMs(1, {}, () => 0.999)).toBeLessThan(2_000);
    expect(backoffDelayMs(4, {}, () => 0.999)).toBeLessThan(16_000);
    expect(backoffDelayMs(50, {}, () => 0.999)).toBeLessThanOrEqual(5 * 60_000);
  });

  it('interpreta Retry-After en segundos y como fecha HTTP', () => {
    expect(parseRetryAfterMs('10')).toBe(10_000);
    const now = Date.parse('2026-12-18T12:00:00Z');
    expect(parseRetryAfterMs('Fri, 18 Dec 2026 12:00:30 GMT', now)).toBe(30_000);
    expect(parseRetryAfterMs(null)).toBeUndefined();
  });
});
