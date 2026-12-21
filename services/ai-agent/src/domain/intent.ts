export type Intent =
  | { kind: 'vehicle'; vehicleId: string }
  | { kind: 'stopped'; minMinutes: number; criticalOnly: boolean }
  | { kind: 'offline' }
  | { kind: 'speeding' }
  | { kind: 'alerts' }
  | { kind: 'zones' }
  | { kind: 'summary' }
  | { kind: 'unknown' };

const normalize = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

/**
 * Clasificador determinista de intención (modo sin LLM). No pretende competir con el modelo:
 * garantiza que la demo y los tests funcionen sin API key y sirve de fallback de bajo costo.
 */
export function parseIntent(message: string): Intent {
  const vehicle = message.match(/\b([A-Za-z]{2,5}-\d{1,5})\b/);
  if (vehicle) return { kind: 'vehicle', vehicleId: vehicle[1]!.toUpperCase() };

  const text = normalize(message);
  if (/detenid|parad|estacionad|quiet|stopped|sin moverse/.test(text)) {
    const minutes = text.match(/(\d+)\s*(min|minutos|m\b)/);
    const hours = text.match(/(\d+)\s*(h|hora|horas)\b/);
    const minMinutes = minutes ? Number(minutes[1]) : hours ? Number(hours[1]) * 60 : 0;
    return { kind: 'stopped', minMinutes, criticalOnly: /critic|zona|riesgo/.test(text) };
  }
  if (/sin senal|offline|desconect|sin reportar|perdid/.test(text)) return { kind: 'offline' };
  if (/velocidad|exceso|rapido|speed/.test(text)) return { kind: 'speeding' };
  if (/alerta|incidente|evento/.test(text)) return { kind: 'alerts' };
  if (/zonas?\b/.test(text)) return { kind: 'zones' };
  if (/resumen|cuantos|estado general|flota|panorama/.test(text)) return { kind: 'summary' };
  return { kind: 'unknown' };
}
