import type { VehicleState, VehicleStatus, VehicleView } from '@fleet/contracts';

/**
 * Deriva la vista de lectura. `offline` NO se persiste: depende del "ahora" de quien consulta,
 * así que se calcula al leer (evita un job que barra miles de filas cada minuto).
 */
export function toVehicleView(state: VehicleState, now: Date, offlineAfterMs: number): VehicleView {
  const sinceLastSeenMs = now.getTime() - Date.parse(state.lastSeenAt);
  const offline = sinceLastSeenMs > offlineAfterMs;
  const status: VehicleStatus = offline ? 'offline' : state.motion;
  const stoppedMinutes =
    state.motion === 'stopped' && state.stoppedSince
      ? Math.max(0, Math.floor((now.getTime() - Date.parse(state.stoppedSince)) / 60_000))
      : null;
  return {
    ...state,
    status,
    stoppedMinutes,
    minutesSinceLastSeen: Math.max(0, Math.floor(sinceLastSeenMs / 60_000)),
  };
}

export interface VehicleFilter {
  status?: VehicleStatus | undefined;
  minStoppedMinutes?: number | undefined;
  inCriticalZone?: boolean | undefined;
  zoneId?: string | undefined;
}

export function matchesFilter(v: VehicleView, f: VehicleFilter): boolean {
  if (f.status && v.status !== f.status) return false;
  if (f.minStoppedMinutes !== undefined && (v.stoppedMinutes ?? -1) < f.minStoppedMinutes) return false;
  if (f.inCriticalZone !== undefined && v.zoneIds.length > 0 !== f.inCriticalZone) return false;
  if (f.zoneId && !v.zoneIds.includes(f.zoneId)) return false;
  return true;
}
