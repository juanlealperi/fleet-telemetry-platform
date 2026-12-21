import type { Alert, AlertType, ChatRequest, ChatResponse, CriticalZone, VehicleStatus, VehicleView } from '@fleet/contracts';

export interface VehicleSearch {
  status?: VehicleStatus | undefined;
  minStoppedMinutes?: number | undefined;
  inCriticalZone?: boolean | undefined;
  zoneId?: string | undefined;
  limit?: number | undefined;
}

export interface AlertSearch {
  type?: AlertType | undefined;
  vehicleId?: string | undefined;
  sinceMinutes?: number | undefined;
  limit?: number | undefined;
}

export interface FleetSummary {
  total: number;
  moving: number;
  stopped: number;
  offline: number;
  inCriticalZones: number;
  alertsLastHour: number;
}

/**
 * Fuente de datos de SOLO LECTURA para el agente. El LLM nunca toca la base de datos ni construye
 * queries: solo puede invocar estas operaciones con parámetros validados.
 */
export interface FleetDataSource {
  findVehicles(search: VehicleSearch): Promise<VehicleView[]>;
  getVehicle(vehicleId: string): Promise<VehicleView | null>;
  listZones(): Promise<CriticalZone[]>;
  listAlerts(search: AlertSearch): Promise<Alert[]>;
  summary(): Promise<FleetSummary>;
}

/** Puerto del asistente: permite intercambiar Claude por el agente determinista (o por LangChain). */
export interface FleetAssistant {
  readonly provider: ChatResponse['provider'];
  answer(request: ChatRequest): Promise<ChatResponse>;
}
