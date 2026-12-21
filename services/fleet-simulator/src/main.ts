/**
 * Simulador de flota (herramienta de desarrollo / demo).
 * - N vehículos con rutas aleatorias sobre Bogotá.
 * - Algunos "aparcan" en zonas críticas y, al arrancar, envían un BACKLOG de 30 min (como un móvil que
 *   estuvo sin red y sincroniza en bloque al reconectar) -> dispara la alerta de detención > 20 min.
 * - Algunos exceden la velocidad y otros pierden señal de forma intermitente.
 */
import { randomUUID } from 'node:crypto';
import type { PositionEvent, TelemetryBatch } from '@fleet/contracts';
import { createLogger, loadConfig } from '@fleet/service-kit';
import { z } from 'zod';

const logger = createLogger('fleet-simulator');
const config = loadConfig(
  z.object({
    INGEST_URL: z.url().default('http://localhost:4001'),
    INGEST_API_KEY: z.string().default('dev-device-key'),
    SIM_VEHICLES: z.coerce.number().int().min(1).max(5_000).default(40),
    SIM_TICK_MS: z.coerce.number().int().min(250).default(3_000),
  }),
);

const ZONES = [
  { id: 'ZC-CENTRO', lat: 4.5981, lng: -74.0758 },
  { id: 'ZC-PUERTO', lat: 4.6782, lng: -74.1469 },
  { id: 'ZC-SUR', lat: 4.5806, lng: -74.1536 },
  { id: 'ZC-NORTE', lat: 4.7559, lng: -74.0466 },
];
const BOUNDS = { minLat: 4.56, maxLat: 4.78, minLng: -74.18, maxLng: -74.03 };

type Behavior = 'cruiser' | 'parker' | 'speeder' | 'flaky';

interface SimVehicle {
  id: string;
  driverId: string;
  behavior: Behavior;
  lat: number;
  lng: number;
  heading: number;
  speedKmh: number;
  battery: number;
  pauseTicks: number;
  offlineTicks: number;
}

const rand = (min: number, max: number) => min + Math.random() * (max - min);
const jitter = (meters: number) => (Math.random() - 0.5) * (meters / 111_000) * 2;

function createFleet(n: number): SimVehicle[] {
  return Array.from({ length: n }, (_, i) => {
    const behavior: Behavior = i < 4 ? 'parker' : i % 9 === 0 ? 'speeder' : i % 7 === 0 ? 'flaky' : 'cruiser';
    const zone = ZONES[i % ZONES.length]!;
    return {
      id: `TRK-${String(i + 1).padStart(3, '0')}`,
      driverId: `DRV-${String(i + 1).padStart(3, '0')}`,
      behavior,
      lat: behavior === 'parker' ? zone.lat + jitter(80) : rand(BOUNDS.minLat, BOUNDS.maxLat),
      lng: behavior === 'parker' ? zone.lng + jitter(80) : rand(BOUNDS.minLng, BOUNDS.maxLng),
      heading: rand(0, 360),
      speedKmh: behavior === 'parker' ? 0 : rand(20, 55),
      battery: rand(40, 100),
      pauseTicks: 0,
      offlineTicks: 0,
    };
  });
}

function step(v: SimVehicle, dtSec: number): void {
  v.battery = Math.max(5, v.battery - 0.01);
  if (v.behavior === 'parker') {
    v.speedKmh = 0;
    return;
  }
  if (v.pauseTicks > 0) {
    v.pauseTicks--;
    v.speedKmh = 0;
    return;
  }
  if (Math.random() < 0.01) v.pauseTicks = Math.floor(rand(10, 60)); // semáforo, entrega, etc.
  const target = v.behavior === 'speeder' && Math.random() < 0.15 ? rand(95, 115) : rand(20, 60);
  v.speedKmh = Math.max(0, v.speedKmh + (target - v.speedKmh) * 0.3);
  v.heading = (v.heading + rand(-20, 20) + 360) % 360;
  const distKm = (v.speedKmh * dtSec) / 3600;
  const rad = (v.heading * Math.PI) / 180;
  v.lat += (distKm / 111) * Math.cos(rad);
  v.lng += (distKm / (111 * Math.cos((v.lat * Math.PI) / 180))) * Math.sin(rad);
  if (v.lat < BOUNDS.minLat || v.lat > BOUNDS.maxLat || v.lng < BOUNDS.minLng || v.lng > BOUNDS.maxLng) {
    v.heading = (v.heading + 180) % 360;
    v.lat = Math.min(BOUNDS.maxLat, Math.max(BOUNDS.minLat, v.lat));
    v.lng = Math.min(BOUNDS.maxLng, Math.max(BOUNDS.minLng, v.lng));
  }
}

function sample(v: SimVehicle, at: Date): PositionEvent {
  const parked = v.speedKmh === 0;
  return {
    eventId: randomUUID(),
    vehicleId: v.id,
    driverId: v.driverId,
    recordedAt: at.toISOString(),
    lat: Number((v.lat + (parked ? jitter(3) : 0)).toFixed(6)),
    lng: Number((v.lng + (parked ? jitter(3) : 0)).toFixed(6)),
    speedKmh: Number(v.speedKmh.toFixed(1)),
    headingDeg: Number(v.heading.toFixed(0)),
    accuracyM: Number(rand(3, 12).toFixed(1)),
    batteryPct: Number(v.battery.toFixed(0)),
  };
}

async function send(vehicle: SimVehicle, events: PositionEvent[]): Promise<boolean> {
  const batch: TelemetryBatch = { batchId: randomUUID(), deviceId: `sim-${vehicle.id}`, sentAt: new Date().toISOString(), events };
  try {
    const res = await fetch(`${config.INGEST_URL}/v1/telemetry/batch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-device-key': config.INGEST_API_KEY },
      body: JSON.stringify(batch),
      signal: AbortSignal.timeout(5_000),
    });
    if (res.status !== 202) logger.warn({ status: res.status, vehicle: vehicle.id }, 'batch not accepted');
    return res.status === 202;
  } catch (err) {
    logger.warn({ err, vehicle: vehicle.id }, 'ingestion unreachable');
    return false;
  }
}

/** Backlog offline: 30 min de puntos cada 60 s, detenido dentro de una zona crítica. */
async function sendOfflineBacklog(fleet: SimVehicle[]): Promise<void> {
  const parkers = fleet.filter((v) => v.behavior === 'parker');
  const now = Date.now();
  await Promise.all(
    parkers.map((v) => {
      const events = Array.from({ length: 31 }, (_, i) => sample(v, new Date(now - (30 - i) * 60_000)));
      return send(v, events);
    }),
  );
  logger.info({ vehicles: parkers.map((v) => v.id) }, 'offline backlog synced (30 min stopped in critical zones)');
}

const fleet = createFleet(config.SIM_VEHICLES);
logger.info({ vehicles: fleet.length, tickMs: config.SIM_TICK_MS }, 'simulator starting');
await sendOfflineBacklog(fleet);

let ticks = 0;
setInterval(() => {
  const now = new Date();
  ticks++;
  void Promise.all(
    fleet.map(async (v) => {
      step(v, config.SIM_TICK_MS / 1000);
      if (v.behavior === 'flaky') {
        if (v.offlineTicks > 0) {
          v.offlineTicks--;
          return;
        }
        if (Math.random() < 0.02) v.offlineTicks = Math.floor(rand(100, 200)); // pierde señal varios minutos
      }
      await send(v, [sample(v, now)]);
    }),
  ).then(() => {
    if (ticks % 20 === 0) logger.info({ ticks }, 'simulator alive');
  });
}, config.SIM_TICK_MS);
