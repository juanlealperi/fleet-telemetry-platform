import { describe, expect, it } from 'vitest';
import {
  PositionEventSchema,
  TelemetryBatchEnvelopeSchema,
  haversineMeters,
} from '../src/index.js';

const validEvent = {
  eventId: '0f8fad5b-d9cb-469f-a165-70867728950e',
  vehicleId: 'TRK-001',
  recordedAt: '2026-12-18T10:00:00.000Z',
  lat: 4.711,
  lng: -74.0721,
  speedKmh: 42,
};

describe('PositionEventSchema', () => {
  it('acepta un evento válido', () => {
    expect(PositionEventSchema.safeParse(validEvent).success).toBe(true);
  });

  it('rechaza coordenadas fuera de rango', () => {
    expect(PositionEventSchema.safeParse({ ...validEvent, lat: 123 }).success).toBe(false);
  });

  it('rechaza eventId que no es UUID (la idempotencia depende de él)', () => {
    expect(PositionEventSchema.safeParse({ ...validEvent, eventId: 'abc' }).success).toBe(false);
  });

  it('rechaza vehicleId con caracteres peligrosos', () => {
    expect(PositionEventSchema.safeParse({ ...validEvent, vehicleId: "x'; DROP" }).success).toBe(
      false,
    );
  });
});

describe('TelemetryBatchEnvelopeSchema', () => {
  it('no valida los eventos internos (aceptación parcial) pero sí el sobre', () => {
    const result = TelemetryBatchEnvelopeSchema.safeParse({
      batchId: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
      deviceId: 'device-1',
      sentAt: '2026-12-18T10:00:00Z',
      events: [validEvent, { garbage: true }],
    });
    expect(result.success).toBe(true);
  });

  it('rechaza lotes vacíos', () => {
    const result = TelemetryBatchEnvelopeSchema.safeParse({
      batchId: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
      deviceId: 'device-1',
      sentAt: '2026-12-18T10:00:00Z',
      events: [],
    });
    expect(result.success).toBe(false);
  });
});

describe('haversineMeters', () => {
  it('calcula ~111 km por grado de latitud', () => {
    const d = haversineMeters({ lat: 0, lng: 0 }, { lat: 1, lng: 0 });
    expect(d).toBeGreaterThan(111_000);
    expect(d).toBeLessThan(111_400);
  });

  it('es 0 para el mismo punto', () => {
    expect(haversineMeters({ lat: 4.7, lng: -74 }, { lat: 4.7, lng: -74 })).toBe(0);
  });
});
