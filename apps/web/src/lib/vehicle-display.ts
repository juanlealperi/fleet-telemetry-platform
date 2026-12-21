import type { VehicleStatus, VehicleView } from "@fleet/contracts";
import { OFFLINE_AFTER_MS } from "./fleet-api";

/**
 * El servidor calcula `status` al emitir; si un vehículo deja de reportar no llegan más eventos,
 * así que el cliente re-deriva "offline" con su propio reloj.
 */
export function displayStatus(v: VehicleView, now: number): VehicleStatus {
  return now - Date.parse(v.lastSeenAt) > OFFLINE_AFTER_MS ? "offline" : v.status === "offline" ? v.motion : v.status;
}

export function stoppedMinutes(v: VehicleView, now: number): number | null {
  return v.motion === "stopped" && v.stoppedSince ? Math.max(0, Math.floor((now - Date.parse(v.stoppedSince)) / 60_000)) : null;
}

export const STATUS_LABEL: Record<VehicleStatus, string> = {
  moving: "En movimiento",
  stopped: "Detenido",
  offline: "Sin señal",
};

export const STATUS_COLOR: Record<VehicleStatus, string> = {
  moving: "#22c55e",
  stopped: "#f59e0b",
  offline: "#64748b",
};

export function timeAgo(iso: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 10) return "ahora";
  if (s < 60) return `hace ${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `hace ${m} min`;
  return `hace ${Math.floor(m / 60)} h ${m % 60} min`;
}
