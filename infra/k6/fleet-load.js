/**
 * Prueba de carga y caos — Fleet Telemetry
 *
 * Simula cientos de vehículos (1 VU = 1 vehículo) enviando lotes de posiciones a ingestion-api e inyecta:
 *   - 10% de peticiones DUPLICADAS (reenvío idéntico del lote anterior: mismo batchId y eventIds,
 *     como haría un móvil que no recibió la respuesta por un corte de red).
 *   -  5% de peticiones ERRÓNEAS (JSON corrupto, sobre inválido, credencial inválida, coordenadas imposibles).
 *
 * Verifica: latencia (p95/p99), que los lotes válidos se acepten, que los duplicados sean idempotentes,
 * que los errores inyectados se rechacen con 4xx (nunca 5xx) y, al final, que en TimescaleDB no
 * existan filas duplicadas (positionsStored == distinctEvents).
 *
 *   docker compose --profile load run --rm k6
 *   k6 run -e VEHICLES=500 -e DURATION=5m infra/k6/fleet-load.js
 */
import http from 'k6/http';
import crypto from 'k6/crypto';
import { check, sleep } from 'k6';
import { Counter, Rate } from 'k6/metrics';

const INGEST_URL = __ENV.INGEST_URL || 'http://localhost:4001';
const FLEET_API_URL = __ENV.FLEET_API_URL || 'http://localhost:4000';
const DEVICE_KEY = __ENV.INGEST_API_KEY || 'dev-device-key';
const VEHICLES = Number(__ENV.VEHICLES || 300);
const DURATION = __ENV.DURATION || '2m';
const DUPLICATE_RATIO = Number(__ENV.DUPLICATE_RATIO || 0.1);
const ERROR_RATIO = Number(__ENV.ERROR_RATIO || 0.05);

export const options = {
  scenarios: {
    fleet: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '20s', target: VEHICLES }, // los vehículos se van conectando
        { duration: DURATION, target: VEHICLES },
        { duration: '10s', target: 0 },
      ],
      gracefulRampDown: '5s',
    },
  },
  thresholds: {
    'http_req_duration{kind:valid}': ['p(95)<300', 'p(99)<1000'],
    valid_batch_accepted: ['rate>0.99'],
    duplicate_batch_idempotent: ['rate>0.99'],
    injected_error_handled: ['rate==1'],
    server_errors: ['count==0'],
    checks: ['rate>0.99'],
  },
  summaryTrendStats: ['avg', 'p(50)', 'p(95)', 'p(99)', 'max'],
};

const validAccepted = new Rate('valid_batch_accepted');
const duplicateIdempotent = new Rate('duplicate_batch_idempotent');
const injectedErrorHandled = new Rate('injected_error_handled');
const serverErrors = new Counter('server_errors');
const eventsSent = new Counter('events_sent');
const duplicateEventsSent = new Counter('duplicate_events_sent');

function uuidv4() {
  const b = new Uint8Array(crypto.randomBytes(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const headers = { 'content-type': 'application/json', 'x-device-key': DEVICE_KEY };

// Estado por VU (cada VU es un vehículo con su propia ruta).
let vehicle = null;
let lastBatch = null;

function initVehicle() {
  const id = `K6-${String(__VU).padStart(4, '0')}`;
  return {
    id,
    lat: 4.58 + Math.random() * 0.18,
    lng: -74.17 + Math.random() * 0.12,
    heading: Math.random() * 360,
    speed: 20 + Math.random() * 40,
  };
}

function nextPositions(count) {
  const events = [];
  for (let i = 0; i < count; i++) {
    vehicle.heading = (vehicle.heading + (Math.random() - 0.5) * 30 + 360) % 360;
    vehicle.speed = Math.max(0, Math.min(110, vehicle.speed + (Math.random() - 0.5) * 10));
    const km = (vehicle.speed * 1) / 3600;
    const rad = (vehicle.heading * Math.PI) / 180;
    vehicle.lat = Math.min(4.8, Math.max(4.55, vehicle.lat + (km / 111) * Math.cos(rad)));
    vehicle.lng = Math.min(-74.0, Math.max(-74.2, vehicle.lng + (km / 111) * Math.sin(rad)));
    events.push({
      eventId: uuidv4(),
      vehicleId: vehicle.id,
      driverId: `DRV-${vehicle.id}`,
      recordedAt: new Date(Date.now() - (count - i) * 1000).toISOString(),
      lat: Number(vehicle.lat.toFixed(6)),
      lng: Number(vehicle.lng.toFixed(6)),
      speedKmh: Number(vehicle.speed.toFixed(1)),
      headingDeg: Math.round(vehicle.heading),
      accuracyM: 5,
    });
  }
  return events;
}

function postBatch(body, kind, extraHeaders = {}) {
  const res = http.post(`${INGEST_URL}/v1/telemetry/batch`, typeof body === 'string' ? body : JSON.stringify(body), {
    headers: { ...headers, ...extraHeaders },
    tags: { kind },
  });
  if (res.status >= 500) serverErrors.add(1, { kind });
  return res;
}

function sendValid() {
  // Lotes pequeños (envío periódico) y, ocasionalmente, una ráfaga grande (sincronización tras estar offline).
  const size = Math.random() < 0.03 ? 50 + Math.floor(Math.random() * 50) : 1 + Math.floor(Math.random() * 5);
  const batch = { batchId: uuidv4(), deviceId: `k6-device-${__VU}`, sentAt: new Date().toISOString(), events: nextPositions(size) };
  const res = postBatch(batch, 'valid');
  const ok = check(res, {
    'valid: 202': (r) => r.status === 202,
    'valid: todos aceptados': (r) => r.status === 202 && r.json('accepted').length === size,
  });
  validAccepted.add(ok);
  if (res.status === 202) {
    eventsSent.add(size);
    lastBatch = batch;
  }
}

function sendDuplicate() {
  const res = postBatch(lastBatch, 'duplicate');
  duplicateEventsSent.add(lastBatch.events.length);
  const ok = check(res, {
    'duplicate: 202 (idempotente)': (r) => r.status === 202,
    'duplicate: reportado como aceptado': (r) => r.status === 202 && r.json('accepted').length === lastBatch.events.length,
  });
  duplicateIdempotent.add(ok);
}

const ERROR_CASES = [
  { name: 'malformed-json', send: () => postBatch('{"batchId": "oops", "events": [', 'error'), expect: (r) => r.status === 400 },
  {
    name: 'invalid-envelope',
    send: () => postBatch({ deviceId: 'x', events: [] }, 'error'),
    expect: (r) => r.status === 400,
  },
  {
    name: 'bad-credentials',
    send: () => postBatch({ batchId: uuidv4(), deviceId: 'x', sentAt: new Date().toISOString(), events: nextPositions(1) }, 'error', { 'x-device-key': 'stolen-key' }),
    expect: (r) => r.status === 401,
  },
  {
    name: 'impossible-coordinates',
    send: () => {
      const events = nextPositions(3).map((e) => ({ ...e, lat: 999, lng: -999 }));
      return postBatch({ batchId: uuidv4(), deviceId: 'x', sentAt: new Date().toISOString(), events }, 'error');
    },
    // Aceptación parcial: el sobre es válido (202) pero TODOS los eventos se rechazan con motivo.
    expect: (r) => r.status === 202 && r.json('accepted').length === 0 && r.json('rejected').length === 3,
  },
];

export default function () {
  if (!vehicle) vehicle = initVehicle();
  const roll = Math.random();

  if (roll < DUPLICATE_RATIO && lastBatch) {
    sendDuplicate();
  } else if (roll < DUPLICATE_RATIO + ERROR_RATIO) {
    const scenario = ERROR_CASES[Math.floor(Math.random() * ERROR_CASES.length)];
    const res = scenario.send();
    injectedErrorHandled.add(check(res, { [`error(${scenario.name}): rechazado correctamente`]: scenario.expect }));
  } else {
    sendValid();
  }
  sleep(1 + Math.random()); // ~1 lote cada 1-2 s por vehículo
}

export function teardown() {
  // Damos tiempo al procesador para drenar Kafka y luego verificamos la invariante de idempotencia.
  sleep(15);
  const res = http.get(`${FLEET_API_URL}/v1/stats`);
  if (res.status !== 200) {
    console.warn(`No se pudo verificar idempotencia: /v1/stats -> ${res.status}`);
    return;
  }
  const stats = res.json();
  console.log(`TimescaleDB: positionsStored=${stats.positionsStored} distinctEvents=${stats.distinctEvents} vehicles=${stats.vehicles} alerts=${stats.alerts}`);
  check(stats, {
    'idempotencia end-to-end: sin filas duplicadas en TimescaleDB': (s) => s.positionsStored === s.distinctEvents,
  });
}
