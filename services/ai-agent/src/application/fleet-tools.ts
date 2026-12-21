import { AlertTypeSchema, VehicleIdSchema, VehicleStatusSchema, type VehicleView } from '@fleet/contracts';
import { z } from 'zod';
import type { FleetDataSource } from './ports.js';

/**
 * Catálogo de herramientas independiente del proveedor LLM. Cada herramienta:
 * - tiene un esquema Zod estricto (el input del modelo es NO confiable),
 * - es de solo lectura y acotada (límites de resultados),
 * - devuelve datos compactos (menos tokens, menos latencia, menos costo).
 */
export interface FleetTool<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  inputSchema: S;
  run(input: z.infer<S>, data: FleetDataSource): Promise<unknown>;
}

const defineTool = <S extends z.ZodType>(tool: FleetTool<S>) => tool;

/** Proyección compacta de un vehículo para el contexto del modelo. */
export const compactVehicle = (v: VehicleView) => ({
  vehicleId: v.vehicleId,
  driverId: v.driverId,
  status: v.status,
  stoppedMinutes: v.stoppedMinutes,
  speedKmh: v.speedKmh,
  criticalZoneIds: v.zoneIds,
  minutesSinceLastSeen: v.minutesSinceLastSeen,
  batteryPct: v.batteryPct,
  position: { lat: Number(v.lat.toFixed(5)), lng: Number(v.lng.toFixed(5)) },
});

export const findVehiclesTool = defineTool({
  name: 'find_vehicles',
  description:
    'Busca vehículos por estado actual. Úsala para preguntas como "¿qué vehículos llevan más de N minutos detenidos en zonas críticas?" ' +
    '(status=stopped, minStoppedMinutes=N, inCriticalZone=true), "¿cuáles están sin señal?" (status=offline) o "¿quiénes están en la zona X?" (zoneId). ' +
    'Resultados ordenados por minutos detenido (desc).',
  inputSchema: z.object({
    status: VehicleStatusSchema.optional().describe('moving | stopped | offline (offline = sin reportar hace > 5 min)'),
    minStoppedMinutes: z.number().int().min(0).max(10_080).optional().describe('Mínimo de minutos detenido'),
    inCriticalZone: z.boolean().optional().describe('true = solo dentro de alguna zona crítica'),
    zoneId: z.string().max(64).optional().describe('Id de zona crítica (ver list_critical_zones)'),
    limit: z.number().int().min(1).max(200).optional().describe('Máximo de resultados (por defecto 50)'),
  }),
  run: async (input, data) => {
    const vehicles = await data.findVehicles({ ...input, limit: input.limit ?? 50 });
    return { count: vehicles.length, vehicles: vehicles.map(compactVehicle) };
  },
});

export const getVehicleTool = defineTool({
  name: 'get_vehicle',
  description: 'Estado actual detallado de un vehículo por su id (p. ej. "TRK-007").',
  inputSchema: z.object({ vehicleId: VehicleIdSchema }),
  run: async ({ vehicleId }, data) => {
    const v = await data.getVehicle(vehicleId);
    return v ? compactVehicle(v) : { error: `No existe el vehículo ${vehicleId}` };
  },
});

export const listZonesTool = defineTool({
  name: 'list_critical_zones',
  description: 'Lista las zonas críticas configuradas (id, nombre, centro y radio en metros).',
  inputSchema: z.object({}),
  run: async (_input, data) => data.listZones(),
});

export const recentAlertsTool = defineTool({
  name: 'get_recent_alerts',
  description: 'Alertas recientes (detención prolongada en zona crítica, exceso de velocidad). Filtrables por tipo y vehículo.',
  inputSchema: z.object({
    type: AlertTypeSchema.optional(),
    vehicleId: VehicleIdSchema.optional(),
    sinceMinutes: z.number().int().min(1).max(10_080).optional().describe('Ventana hacia atrás (por defecto 60)'),
    limit: z.number().int().min(1).max(100).optional(),
  }),
  run: async (input, data) =>
    data.listAlerts({ ...input, sinceMinutes: input.sinceMinutes ?? 60, limit: input.limit ?? 20 }),
});

export const fleetSummaryTool = defineTool({
  name: 'get_fleet_summary',
  description: 'Resumen agregado de la flota: total, en movimiento, detenidos, sin señal, en zonas críticas y alertas de la última hora.',
  inputSchema: z.object({}),
  run: async (_input, data) => data.summary(),
});

export const fleetTools: FleetTool[] = [
  findVehiclesTool,
  getVehicleTool,
  listZonesTool,
  recentAlertsTool,
  fleetSummaryTool,
] as FleetTool[];
