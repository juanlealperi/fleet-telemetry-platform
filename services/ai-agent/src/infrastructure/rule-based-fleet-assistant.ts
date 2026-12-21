import type { Alert, ChatRequest, ChatResponse, CriticalZone, ToolInvocation } from '@fleet/contracts';
import { parseIntent } from '../domain/intent.js';
import {
  findVehiclesTool,
  fleetSummaryTool,
  getVehicleTool,
  listZonesTool,
  recentAlertsTool,
  type compactVehicle,
  type FleetTool,
} from '../application/fleet-tools.js';
import type { FleetAssistant, FleetDataSource, FleetSummary } from '../application/ports.js';

type CompactVehicle = ReturnType<typeof compactVehicle>;

/**
 * Asistente determinista: misma interfaz y MISMAS herramientas que el agente LLM.
 * Útil para demo sin API key, tests de contrato y como degradación de bajo costo.
 */
export class RuleBasedFleetAssistant implements FleetAssistant {
  readonly provider = 'mock' as const;

  constructor(private readonly data: FleetDataSource) {}

  async answer(request: ChatRequest): Promise<ChatResponse> {
    const toolCalls: ToolInvocation[] = [];
    const call = async <T>(tool: FleetTool, input: Record<string, unknown>): Promise<T> => {
      toolCalls.push({ name: tool.name, input });
      return (await tool.run(tool.inputSchema.parse(input), this.data)) as T;
    };

    const intent = parseIntent(request.message);
    let answer: string;

    switch (intent.kind) {
      case 'vehicle': {
        const v = await call<CompactVehicle | { error: string }>(getVehicleTool, { vehicleId: intent.vehicleId });
        answer = 'error' in v ? v.error : `**${v.vehicleId}**: ${describe(v)}`;
        break;
      }
      case 'stopped': {
        const zones = intent.criticalOnly ? await call<CriticalZone[]>(listZonesTool, {}) : [];
        const result = await call<{ count: number; vehicles: CompactVehicle[] }>(findVehiclesTool, {
          status: 'stopped',
          minStoppedMinutes: intent.minMinutes,
          ...(intent.criticalOnly ? { inCriticalZone: true } : {}),
        });
        const scope = `${intent.minMinutes > 0 ? ` más de ${intent.minMinutes} min` : ''}${intent.criticalOnly ? ' en zonas críticas' : ''}`;
        answer =
          result.count === 0
            ? `No hay vehículos detenidos${scope}. ✅`
            : `Hay **${result.count}** vehículo(s) detenido(s)${scope}:\n` +
              listVehicles(result.vehicles, zones);
        break;
      }
      case 'offline': {
        const result = await call<{ count: number; vehicles: CompactVehicle[] }>(findVehiclesTool, { status: 'offline' });
        answer =
          result.count === 0
            ? 'Todos los vehículos están reportando. ✅'
            : `**${result.count}** vehículo(s) sin señal:\n` +
              result.vehicles.slice(0, 10).map((v) => `- ${v.vehicleId}: última señal hace ${v.minutesSinceLastSeen} min`).join('\n');
        break;
      }
      case 'speeding':
      case 'alerts': {
        const alerts = await call<Alert[]>(recentAlertsTool, intent.kind === 'speeding' ? { type: 'SPEEDING' } : {});
        answer =
          alerts.length === 0
            ? 'Sin alertas en los últimos 60 minutos.'
            : `Últimas ${alerts.length} alerta(s) (60 min):\n` + alerts.slice(0, 10).map((a) => `- ${a.message}`).join('\n');
        break;
      }
      case 'zones': {
        const zones = await call<CriticalZone[]>(listZonesTool, {});
        answer = `Zonas críticas configuradas (${zones.length}):\n` + zones.map((z) => `- ${z.name} (${z.zoneId}), radio ${z.radiusM} m`).join('\n');
        break;
      }
      case 'summary': {
        const s = await call<FleetSummary>(fleetSummaryTool, {});
        answer = `Flota: **${s.total}** vehículos — ${s.moving} en movimiento, ${s.stopped} detenidos, ${s.offline} sin señal. ${s.inCriticalZones} en zonas críticas. Alertas última hora: ${s.alertsLastHour}.`;
        break;
      }
      default:
        answer =
          'Modo sin LLM: puedo responder sobre vehículos detenidos (p. ej. "¿Qué vehículos llevan detenidos más de 20 minutos en zonas críticas?"), vehículos sin señal, alertas, exceso de velocidad, zonas críticas, el resumen de la flota o un vehículo por id (TRK-001).';
    }

    return { answer, provider: this.provider, toolCalls, degraded: false };
  }
}

function describe(v: CompactVehicle): string {
  const motion =
    v.status === 'stopped'
      ? `detenido hace ${v.stoppedMinutes ?? 0} min`
      : v.status === 'moving'
        ? `en movimiento a ${Math.round(v.speedKmh)} km/h`
        : `sin señal hace ${v.minutesSinceLastSeen} min`;
  const zone = v.criticalZoneIds.length ? `, en zona crítica ${v.criticalZoneIds.join(', ')}` : '';
  return `${motion}${zone}. Última señal hace ${v.minutesSinceLastSeen} min.`;
}

function listVehicles(vehicles: CompactVehicle[], zones: CriticalZone[]): string {
  const zoneName = (id: string) => zones.find((z) => z.zoneId === id)?.name ?? id;
  const lines = vehicles.slice(0, 10).map((v) => {
    const where = v.criticalZoneIds.length ? ` — ${v.criticalZoneIds.map(zoneName).join(', ')}` : '';
    return `- **${v.vehicleId}**: ${v.stoppedMinutes ?? 0} min detenido${where}`;
  });
  if (vehicles.length > 10) lines.push(`- … y ${vehicles.length - 10} más`);
  return lines.join('\n');
}
