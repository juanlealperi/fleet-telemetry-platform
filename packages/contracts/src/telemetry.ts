import { z } from 'zod';
import { LatitudeSchema, LongitudeSchema } from './geo.js';

/** Tamaño máximo de lote aceptado por la API de ingesta (la app móvil envía <= 100). */
export const MAX_BATCH_SIZE = 500;

export const VehicleIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, 'vehicleId solo admite [A-Za-z0-9_-]');

const IsoDateTime = z.iso.datetime({ offset: true });

/**
 * Lectura GPS capturada en el dispositivo.
 * `eventId` se genera EN EL DISPOSITIVO (UUID): es la llave de idempotencia de punta a punta,
 * lo que permite reintentar envíos sin crear duplicados.
 */
export const PositionEventSchema = z.object({
  eventId: z.uuid(),
  vehicleId: VehicleIdSchema,
  driverId: z.string().min(1).max(64).optional(),
  recordedAt: IsoDateTime,
  lat: LatitudeSchema,
  lng: LongitudeSchema,
  speedKmh: z.number().min(0).max(400).optional(),
  headingDeg: z.number().min(0).max(360).optional(),
  accuracyM: z.number().min(0).max(10_000).optional(),
  batteryPct: z.number().min(0).max(100).optional(),
});
export type PositionEvent = z.infer<typeof PositionEventSchema>;

/**
 * Sobre del lote. Los eventos se validan UNO A UNO (aceptación parcial): un evento corrupto
 * no debe bloquear la cola offline del dispositivo ni descartar los válidos del mismo lote.
 */
export const TelemetryBatchEnvelopeSchema = z.object({
  batchId: z.uuid(),
  deviceId: z.string().min(1).max(128),
  sentAt: IsoDateTime,
  events: z.array(z.unknown()).min(1).max(MAX_BATCH_SIZE),
});
export type TelemetryBatchEnvelope = z.infer<typeof TelemetryBatchEnvelopeSchema>;

/** Lote tal como lo construye un cliente (app móvil, simulador). */
export interface TelemetryBatch {
  batchId: string;
  deviceId: string;
  sentAt: string;
  events: PositionEvent[];
}

export const RejectedEventSchema = z.object({
  index: z.number().int().nonnegative(),
  eventId: z.string().nullable(),
  reason: z.string(),
});
export type RejectedEvent = z.infer<typeof RejectedEventSchema>;

/** Respuesta 202 de la ingesta: qué eventos se aceptaron y cuáles se rechazaron definitivamente. */
export const BatchIngestResultSchema = z.object({
  batchId: z.uuid(),
  accepted: z.array(z.uuid()),
  rejected: z.array(RejectedEventSchema),
  duplicatesDropped: z.number().int().nonnegative(),
});
export type BatchIngestResult = z.infer<typeof BatchIngestResultSchema>;

/** Registro publicado en Kafka (`telemetry.positions.v1`). Versionado explícito del esquema. */
export const TelemetryRecordSchema = PositionEventSchema.extend({
  schemaVersion: z.literal(1),
  deviceId: z.string().min(1).max(128),
  receivedAt: IsoDateTime,
});
export type TelemetryRecord = z.infer<typeof TelemetryRecordSchema>;
