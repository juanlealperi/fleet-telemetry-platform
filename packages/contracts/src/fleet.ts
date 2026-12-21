import { z } from 'zod';
import { LatitudeSchema, LongitudeSchema } from './geo.js';
import { VehicleIdSchema } from './telemetry.js';

const IsoDateTime = z.iso.datetime({ offset: true });

export const CriticalZoneSchema = z.object({
  zoneId: z.string().min(1),
  name: z.string().min(1),
  center: z.object({ lat: LatitudeSchema, lng: LongitudeSchema }),
  radiusM: z.number().positive(),
});
export type CriticalZone = z.infer<typeof CriticalZoneSchema>;

/** Estado de movimiento persistido por el procesador. */
export const MotionStatusSchema = z.enum(['moving', 'stopped']);
export type MotionStatus = z.infer<typeof MotionStatusSchema>;

/**
 * Estado actual de un vehículo (read model). Lo escribe `telemetry-processor`, se publica en el
 * tópico compactado `fleet.vehicle-state.v1` (key = vehicleId) y se guarda en `vehicle_state`.
 */
export const VehicleStateSchema = z.object({
  vehicleId: VehicleIdSchema,
  driverId: z.string().nullable(),
  lat: LatitudeSchema,
  lng: LongitudeSchema,
  speedKmh: z.number().min(0),
  headingDeg: z.number().nullable(),
  batteryPct: z.number().nullable(),
  motion: MotionStatusSchema,
  /** Desde cuándo está detenido (hora del dispositivo). null si está en movimiento. */
  stoppedSince: IsoDateTime.nullable(),
  /** Zonas críticas en las que se encuentra actualmente. */
  zoneIds: z.array(z.string()),
  /** Evita alertas repetidas en el mismo episodio de detención. */
  stopAlertRaised: z.boolean(),
  lastEventId: z.uuid(),
  lastSeenAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type VehicleState = z.infer<typeof VehicleStateSchema>;

/** Vista enriquecida que expone `fleet-api` (status `offline` se deriva al leer). */
export const VehicleStatusSchema = z.enum(['moving', 'stopped', 'offline']);
export type VehicleStatus = z.infer<typeof VehicleStatusSchema>;

export const VehicleViewSchema = VehicleStateSchema.extend({
  status: VehicleStatusSchema,
  stoppedMinutes: z.number().nullable(),
  minutesSinceLastSeen: z.number(),
});
export type VehicleView = z.infer<typeof VehicleViewSchema>;

export const AlertTypeSchema = z.enum(['STOPPED_IN_CRITICAL_ZONE', 'SPEEDING']);
export type AlertType = z.infer<typeof AlertTypeSchema>;

export const AlertSeveritySchema = z.enum(['info', 'warning', 'critical']);
export type AlertSeverity = z.infer<typeof AlertSeveritySchema>;

export const AlertSchema = z.object({
  alertId: z.uuid(),
  type: AlertTypeSchema,
  severity: AlertSeveritySchema,
  vehicleId: VehicleIdSchema,
  zoneId: z.string().nullable(),
  message: z.string(),
  /** Hora del evento que disparó la alerta (reloj del dispositivo). */
  triggeredAt: IsoDateTime,
  /** Evento origen: hace la alerta idempotente ante reprocesos. */
  sourceEventId: z.uuid(),
});
export type Alert = z.infer<typeof AlertSchema>;

export const PositionPointSchema = z.object({
  recordedAt: IsoDateTime,
  lat: LatitudeSchema,
  lng: LongitudeSchema,
  speedKmh: z.number().nullable(),
});
export type PositionPoint = z.infer<typeof PositionPointSchema>;

export const FleetStatsSchema = z.object({
  positionsStored: z.number().int(),
  distinctEvents: z.number().int(),
  vehicles: z.number().int(),
  alerts: z.number().int(),
});
export type FleetStats = z.infer<typeof FleetStatsSchema>;

/**
 * Eventos que el dashboard recibe por SSE.
 * `vehicles` llega COALESCIDO (último estado por vehículo, ~1 s): con miles de vehículos emitiendo
 * cada pocos segundos, empujar cada cambio individual saturaría al navegador.
 */
export type FleetStreamEvent =
  | { type: 'snapshot'; vehicles: VehicleView[]; alerts: Alert[] }
  | { type: 'vehicles'; vehicles: VehicleView[] }
  | { type: 'alert'; alert: Alert };
