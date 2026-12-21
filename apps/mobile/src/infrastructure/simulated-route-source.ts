import type { LocationSource } from '../application/ports';
import type { LocationFix } from '../domain/location-fix';

/** Ruta circular por Bogotá que entra a la "Zona de carga restringida Centro" (ZC-CENTRO). */
const ROUTE: { lat: number; lng: number; dwellTicks?: number }[] = [
  { lat: 4.6097, lng: -74.0817 },
  { lat: 4.6045, lng: -74.0790 },
  { lat: 4.5981, lng: -74.0758, dwellTicks: 45 }, // parada dentro de la zona crítica
  { lat: 4.5925, lng: -74.0712 },
  { lat: 4.6010, lng: -74.0665 },
  { lat: 4.6120, lng: -74.0700 },
];

const toRad = (d: number) => (d * Math.PI) / 180;
function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

const METERS_PER_DEG_LAT = 111_320;
const GOLDEN_ANGLE_DEG = 137.508;

/** Número del vehículo (TRK-901 → 901) o, si no termina en dígitos, un hash FNV-1a del id. */
function vehicleNumber(vehicleId: string): number {
  const digits = /(\d+)$/.exec(vehicleId)?.[1];
  if (digits) return Number(digits.slice(-6));
  let h = 0x811c9dc5;
  for (let i = 0; i < vehicleId.length; i++) {
    h ^= vehicleId.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * Desplazamiento determinista de la ruta por vehículo: 250–450 m, en una dirección que avanza el ángulo
 * áureo por cada número de vehículo, así que ids consecutivos (TRK-900, TRK-901…) quedan bien separados.
 * Sin él, dos vehículos simulados comparten coordenadas y en el mapa se ve un solo marcador.
 * Con ≤ 450 m, la parada sigue dentro de ZC-CENTRO (radio 600 m), así que la regla de zona crítica aplica.
 */
export function routeOffsetFor(vehicleId: string): { dLat: number; dLng: number } {
  const n = vehicleNumber(vehicleId);
  const angle = toRad((n * GOLDEN_ANGLE_DEG) % 360);
  const meters = 250 + ((n * 61) % 201);
  const refLat = ROUTE[0]!.lat;
  return {
    dLat: (meters * Math.cos(angle)) / METERS_PER_DEG_LAT,
    dLng: (meters * Math.sin(angle)) / (METERS_PER_DEG_LAT * Math.cos(toRad(refLat))),
  };
}

/**
 * Fuente simulada para emuladores/sustentación: recorre la ruta a ~40 km/h y se detiene dentro de una
 * zona crítica. Implementa el mismo puerto que el GPS real (LSP): el resto de la app no distingue.
 * Cada vehículo usa su propia variante de la ruta; al cambiar de vehículo, el recorrido empieza de cero.
 */
export class SimulatedRouteSource implements LocationSource {
  readonly kind = 'simulated' as const;
  private timer: ReturnType<typeof setInterval> | null = null;
  private segment = 0;
  private progressM = 0;
  private dwell = 0;
  private vehicle: string | null = null;
  private offset = { dLat: 0, dLng: 0 };

  constructor(
    private readonly currentVehicleId: () => string = () => 'TRK-900',
    private readonly tickMs = 2_000,
    private readonly speedKmh = 40,
  ) {}

  async start(onFix: (fix: LocationFix) => void): Promise<void> {
    const vehicleId = this.currentVehicleId();
    if (vehicleId !== this.vehicle) {
      this.vehicle = vehicleId;
      this.offset = routeOffsetFor(vehicleId);
      this.segment = 0;
      this.progressM = 0;
      this.dwell = 0;
    }
    this.timer = setInterval(() => onFix(this.next()), this.tickMs);
    onFix(this.next());
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private next(): LocationFix {
    const from = ROUTE[this.segment % ROUTE.length]!;
    const to = ROUTE[(this.segment + 1) % ROUTE.length]!;
    const fix = (lat: number, lng: number, speedMs: number, heading: number | null): LocationFix => ({
      latitude: lat + this.offset.dLat,
      longitude: lng + this.offset.dLng,
      accuracy: 5 + Math.random() * 5,
      speed: speedMs,
      heading,
      timestamp: Date.now(),
    });

    if (this.dwell > 0) {
      this.dwell--;
      return fix(from.lat + (Math.random() - 0.5) * 2e-5, from.lng + (Math.random() - 0.5) * 2e-5, 0, null);
    }

    const length = distanceM(from, to);
    this.progressM += ((this.speedKmh / 3.6) * this.tickMs) / 1000;
    if (this.progressM >= length) {
      this.segment++;
      this.progressM = 0;
      const arrived = ROUTE[this.segment % ROUTE.length]!;
      this.dwell = arrived.dwellTicks ?? 0;
      return fix(arrived.lat, arrived.lng, 0, null);
    }
    const t = this.progressM / length;
    const heading = (Math.atan2(to.lng - from.lng, to.lat - from.lat) * 180) / Math.PI;
    return fix(from.lat + (to.lat - from.lat) * t, from.lng + (to.lng - from.lng) * t, this.speedKmh / 3.6, (heading + 360) % 360);
  }
}
