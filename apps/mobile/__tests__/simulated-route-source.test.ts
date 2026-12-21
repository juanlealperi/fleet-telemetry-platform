import { routeOffsetFor, SimulatedRouteSource } from '../src/infrastructure/simulated-route-source';
import type { LocationFix } from '../src/domain/location-fix';

const ZC_CENTRO = { lat: 4.5981, lng: -74.0758, radiusM: 600 };

function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

async function firstFix(source: SimulatedRouteSource): Promise<LocationFix> {
  let fix: LocationFix | undefined;
  await source.start((f) => (fix ??= f));
  await source.stop();
  return fix!;
}

describe('SimulatedRouteSource', () => {
  it('cada vehículo recorre su propia variante de la ruta, separada lo suficiente para verse en el mapa', async () => {
    const ids = ['TRK-900', 'TRK-901', 'TRK-902'];
    const fixes = await Promise.all(ids.map((id) => firstFix(new SimulatedRouteSource(() => id))));
    for (let i = 0; i < fixes.length; i++) {
      for (let j = i + 1; j < fixes.length; j++) {
        const a = { lat: fixes[i]!.latitude, lng: fixes[i]!.longitude };
        const b = { lat: fixes[j]!.latitude, lng: fixes[j]!.longitude };
        expect(distanceM(a, b)).toBeGreaterThan(100);
      }
    }
  });

  it('el desplazamiento es determinista y mantiene la parada dentro de la zona crítica', () => {
    expect(routeOffsetFor('TRK-901')).toEqual(routeOffsetFor('TRK-901'));
    for (let n = 0; n < 1000; n++) {
      const { dLat, dLng } = routeOffsetFor(`TRK-${String(n).padStart(3, '0')}`);
      const stop = { lat: ZC_CENTRO.lat + dLat, lng: ZC_CENTRO.lng + dLng };
      expect(distanceM(ZC_CENTRO, stop)).toBeLessThan(ZC_CENTRO.radiusM - 100);
    }
  });

  it('al cambiar de vehículo el recorrido empieza de cero; con el mismo vehículo continúa', async () => {
    jest.useFakeTimers();
    try {
      let vehicleId = 'TRK-900';
      const source = new SimulatedRouteSource(() => vehicleId, 1_000, 200);
      const fixes: LocationFix[] = [];
      await source.start((f) => fixes.push(f));
      jest.advanceTimersByTime(5_000);
      await source.stop();
      const moved = fixes.at(-1)!;

      await source.start((f) => fixes.push(f));
      const resumed = fixes.at(-1)!;
      await source.stop();
      expect(distanceM({ lat: moved.latitude, lng: moved.longitude }, { lat: resumed.latitude, lng: resumed.longitude })).toBeLessThan(100);

      vehicleId = 'TRK-901';
      const fresh = await firstFix(source);
      const expected = await firstFix(new SimulatedRouteSource(() => 'TRK-901', 1_000, 200));
      expect(fresh.latitude).toBeCloseTo(expected.latitude, 6);
      expect(fresh.longitude).toBeCloseTo(expected.longitude, 6);
    } finally {
      jest.useRealTimers();
    }
  });
});
