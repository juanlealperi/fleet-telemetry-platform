import { randomUUID } from 'expo-crypto';
import Storage from 'expo-sqlite/kv-store';
import type { DriverIdentity } from '../domain/location-fix';

const KEYS = { deviceId: 'device.id', vehicleId: 'driver.vehicleId', driverId: 'driver.driverId' } as const;

/** Preferencias del dispositivo en el kv-store de expo-sqlite (persistente y síncrono). */
export class SettingsStore {
  getOrCreateDeviceId(): string {
    const existing = Storage.getItemSync(KEYS.deviceId);
    if (existing) return existing;
    const id = `mobile-${randomUUID()}`;
    Storage.setItemSync(KEYS.deviceId, id);
    return id;
  }

  identity(): DriverIdentity {
    return {
      vehicleId: Storage.getItemSync(KEYS.vehicleId) ?? 'TRK-900',
      driverId: Storage.getItemSync(KEYS.driverId) ?? 'DRV-900',
    };
  }

  setIdentity(identity: DriverIdentity): void {
    Storage.setItemSync(KEYS.vehicleId, identity.vehicleId.trim().toUpperCase());
    Storage.setItemSync(KEYS.driverId, identity.driverId.trim().toUpperCase());
  }
}
