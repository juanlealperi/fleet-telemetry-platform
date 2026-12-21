import { randomUUID } from 'expo-crypto';
import { RecordPositionUseCase } from '../application/record-position';
import { SyncEngine } from '../application/sync-engine';
import { TrackingController } from '../application/tracking-controller';
import { appConfig } from '../config';
import { ExpoLocationSource } from '../infrastructure/expo-location-source';
import { HttpTelemetryGateway } from '../infrastructure/http-telemetry-gateway';
import { NetInfoConnectivityMonitor } from '../infrastructure/netinfo-connectivity';
import { SettingsStore } from '../infrastructure/settings-store';
import { SimulatedRouteSource } from '../infrastructure/simulated-route-source';
import { openOutboxDatabase, SqliteOutboxRepository } from '../infrastructure/sqlite-outbox-repository';
import { SyncScheduler } from '../infrastructure/sync-scheduler';

export interface Container {
  deviceId: string;
  settings: SettingsStore;
  outbox: SqliteOutboxRepository;
  connectivity: NetInfoConnectivityMonitor;
  syncEngine: SyncEngine;
  recordPosition: RecordPositionUseCase;
  tracking: TrackingController;
  scheduler: SyncScheduler;
}

let instance: Promise<Container> | null = null;

/**
 * Composition root (único lugar con `new` de adaptadores). Es un singleton perezoso porque lo
 * comparten la UI y la tarea de background de ubicación (que puede arrancar sin UI en Android).
 */
export function getContainer(): Promise<Container> {
  instance ??= build();
  return instance;
}

async function build(): Promise<Container> {
  const db = await openOutboxDatabase();
  const settings = new SettingsStore();
  const deviceId = settings.getOrCreateDeviceId();
  const ids = { uuid: () => randomUUID() };
  const clock = { now: () => Date.now() };

  const outbox = new SqliteOutboxRepository(db);
  const connectivity = new NetInfoConnectivityMonitor();
  connectivity.start();

  const gateway = new HttpTelemetryGateway(appConfig.ingestUrl, appConfig.deviceKey);
  const syncEngine = new SyncEngine(outbox, gateway, connectivity, clock, ids, deviceId);
  const recordPosition = new RecordPositionUseCase(outbox, ids, () => settings.identity(), {
    maxOutboxRows: appConfig.maxOutboxRows,
    capacityCheckEvery: 200,
  });
  const tracking = new TrackingController(
    { gps: new ExpoLocationSource(), simulated: new SimulatedRouteSource(() => settings.identity().vehicleId) },
    recordPosition,
  );
  const scheduler = new SyncScheduler(syncEngine, connectivity, recordPosition, {
    intervalMs: appConfig.syncIntervalMs,
    threshold: appConfig.syncThreshold,
  });

  return { deviceId, settings, outbox, connectivity, syncEngine, recordPosition, tracking, scheduler };
}
