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

/**
 * Fuente simulada para emuladores/sustentación: recorre la ruta a ~40 km/h y se detiene dentro de una
 * zona crítica. Implementa el mismo puerto que el GPS real (LSP): el resto de la app no distingue.
 */
export class SimulatedRouteSource implements LocationSource {
  readonly kind = 'simulated' as const;
  private timer: ReturnType<typeof setInterval> | null = null;
  private segment = 0;
  private progressM = 0;
  private dwell = 0;

  constructor(
    private readonly tickMs = 2_000,
    private readonly speedKmh = 40,
  ) {}

  async start(onFix: (fix: LocationFix) => void): Promise<void> {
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
      latitude: lat,
      longitude: lng,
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
