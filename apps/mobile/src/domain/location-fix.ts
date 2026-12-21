import { PositionEventSchema, type PositionEvent } from '@fleet/contracts';

/** Lectura cruda del GPS, independiente de la librería que la produce (expo-location, simulador...). */
export interface LocationFix {
  latitude: number;
  longitude: number;
  /** Radio de incertidumbre en metros. */
  accuracy: number | null;
  /** m/s; negativo o null si el SO no lo conoce. */
  speed: number | null;
  heading: number | null;
  /** epoch ms del momento de la lectura (reloj del dispositivo). */
  timestamp: number;
}

export interface DriverIdentity {
  vehicleId: string;
  driverId: string;
}

/** Lecturas con peor precisión que esto se descartan (ruido de GPS en interiores/túneles). */
export const MAX_ACCEPTED_ACCURACY_M = 100;

export type FixDecision = { ok: true; event: PositionEvent } | { ok: false; reason: string };

/**
 * Regla de dominio pura: convierte una lectura GPS en un evento de telemetría válido según el contrato
 * compartido con el backend. El eventId (UUID) se genera aquí, EN EL DISPOSITIVO: es la llave de
 * idempotencia que permite reintentar sin duplicar.
 */
export function toPositionEvent(fix: LocationFix, identity: DriverIdentity, eventId: string): FixDecision {
  if (fix.accuracy !== null && fix.accuracy > MAX_ACCEPTED_ACCURACY_M) {
    return { ok: false, reason: `low accuracy (${Math.round(fix.accuracy)} m)` };
  }
  const candidate = {
    eventId,
    vehicleId: identity.vehicleId,
    driverId: identity.driverId || undefined,
    recordedAt: new Date(fix.timestamp).toISOString(),
    lat: round(fix.latitude, 6),
    lng: round(fix.longitude, 6),
    speedKmh: fix.speed !== null && fix.speed >= 0 ? round(fix.speed * 3.6, 1) : undefined,
    headingDeg: fix.heading !== null && fix.heading >= 0 ? round(fix.heading, 0) : undefined,
    accuracyM: fix.accuracy !== null ? round(fix.accuracy, 1) : undefined,
  };
  const parsed = PositionEventSchema.safeParse(candidate);
  return parsed.success
    ? { ok: true, event: parsed.data }
    : { ok: false, reason: parsed.error.issues.map((i) => i.message).join('; ') };
}

const round = (n: number, decimals: number) => Math.round(n * 10 ** decimals) / 10 ** decimals;
