import {
  haversineMeters,
  type AlertSeverity,
  type AlertType,
  type CriticalZone,
  type TelemetryRecord,
  type VehicleState,
} from '@fleet/contracts';

export interface MotionRules {
  /** Por debajo de esta velocidad el vehículo se considera detenido. */
  stopSpeedKmh: number;
  /** Si el dispositivo no reporta velocidad: desplazamiento menor a esto = detenido. */
  stopRadiusM: number;
  /** Minutos detenido dentro de una zona crítica para disparar alerta. */
  stoppedAlertMinutes: number;
  speedLimitKmh: number;
}

export interface AlertDraft {
  type: AlertType;
  severity: AlertSeverity;
  vehicleId: string;
  zoneId: string | null;
  message: string;
  triggeredAt: string;
  sourceEventId: string;
}

export interface Transition {
  state: VehicleState;
  alerts: AlertDraft[];
  /** false si el evento llegó fuera de orden y no modificó el estado actual. */
  applied: boolean;
}

const minutesBetween = (fromIso: string, toIso: string) =>
  (Date.parse(toIso) - Date.parse(fromIso)) / 60_000;

/**
 * Función pura de transición de estado (núcleo del dominio).
 * - Eventos fuera de orden (muy comunes al sincronizar un backlog offline) se guardan en el histórico
 *   pero NO retroceden el estado actual.
 * - Las alertas son "edge-triggered": una por episodio (detención en zona / entrada en exceso de velocidad),
 *   no una por cada punto GPS.
 */
export function applyPosition(
  prev: VehicleState | null,
  record: TelemetryRecord,
  zones: readonly CriticalZone[],
  rules: MotionRules,
  now: Date,
): Transition {
  if (prev && Date.parse(record.recordedAt) <= Date.parse(prev.lastSeenAt)) {
    return { state: prev, alerts: [], applied: false };
  }

  const point = { lat: record.lat, lng: record.lng };
  const speedKmh = record.speedKmh ?? estimateSpeedKmh(prev, record);
  const stopped =
    record.speedKmh !== undefined
      ? record.speedKmh < rules.stopSpeedKmh
      : prev
        ? haversineMeters(prev, point) < rules.stopRadiusM
        : true;

  const continuingStop = stopped && prev?.motion === 'stopped' && prev.stoppedSince !== null;
  const stoppedSince = stopped ? (continuingStop ? prev!.stoppedSince : record.recordedAt) : null;
  const insideZones = zones.filter((z) => haversineMeters(z.center, point) <= z.radiusM);
  const zoneIds = insideZones.map((z) => z.zoneId);
  let stopAlertRaised = continuingStop ? prev!.stopAlertRaised : false;

  const alerts: AlertDraft[] = [];

  if (stoppedSince && insideZones.length > 0 && !stopAlertRaised) {
    const minutes = minutesBetween(stoppedSince, record.recordedAt);
    if (minutes >= rules.stoppedAlertMinutes) {
      const zone = insideZones[0]!;
      alerts.push({
        type: 'STOPPED_IN_CRITICAL_ZONE',
        severity: 'critical',
        vehicleId: record.vehicleId,
        zoneId: zone.zoneId,
        message: `Vehículo ${record.vehicleId} lleva ${Math.floor(minutes)} min detenido en zona crítica "${zone.name}"`,
        triggeredAt: record.recordedAt,
        sourceEventId: record.eventId,
      });
      stopAlertRaised = true;
    }
  }

  const wasSpeeding = prev !== null && prev.speedKmh > rules.speedLimitKmh;
  if (speedKmh > rules.speedLimitKmh && !wasSpeeding) {
    alerts.push({
      type: 'SPEEDING',
      severity: 'warning',
      vehicleId: record.vehicleId,
      zoneId: zoneIds[0] ?? null,
      message: `Vehículo ${record.vehicleId} a ${Math.round(speedKmh)} km/h (límite ${rules.speedLimitKmh} km/h)`,
      triggeredAt: record.recordedAt,
      sourceEventId: record.eventId,
    });
  }

  const state: VehicleState = {
    vehicleId: record.vehicleId,
    driverId: record.driverId ?? prev?.driverId ?? null,
    lat: record.lat,
    lng: record.lng,
    speedKmh: round1(speedKmh),
    headingDeg: record.headingDeg ?? prev?.headingDeg ?? null,
    batteryPct: record.batteryPct ?? prev?.batteryPct ?? null,
    motion: stopped ? 'stopped' : 'moving',
    stoppedSince,
    zoneIds,
    stopAlertRaised,
    lastEventId: record.eventId,
    lastSeenAt: record.recordedAt,
    updatedAt: now.toISOString(),
  };

  return { state, alerts, applied: true };
}

function estimateSpeedKmh(prev: VehicleState | null, record: TelemetryRecord): number {
  if (!prev) return 0;
  const hours = (Date.parse(record.recordedAt) - Date.parse(prev.lastSeenAt)) / 3_600_000;
  if (hours <= 0) return 0;
  return haversineMeters(prev, record) / 1000 / hours;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
