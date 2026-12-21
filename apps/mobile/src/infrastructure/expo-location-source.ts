import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import type { LocationSource } from '../application/ports';
import type { LocationFix } from '../domain/location-fix';

export const BACKGROUND_LOCATION_TASK = 'fleet-background-location';

export const toFix = (loc: Location.LocationObject): LocationFix => ({
  latitude: loc.coords.latitude,
  longitude: loc.coords.longitude,
  accuracy: loc.coords.accuracy,
  speed: loc.coords.speed,
  heading: loc.coords.heading,
  timestamp: loc.timestamp,
});

/**
 * GPS real. Con permiso "Siempre" usa actualizaciones en background (foreground service en Android,
 * UIBackgroundModes=location en iOS) entregadas a la tarea registrada en `background-location-task.ts`;
 * si no, cae a seguimiento solo en primer plano.
 */
export class ExpoLocationSource implements LocationSource {
  readonly kind = 'gps' as const;
  private watch: Location.LocationSubscription | null = null;
  private backgroundStarted = false;

  async start(onFix: (fix: LocationFix) => void): Promise<void> {
    const foreground = await Location.requestForegroundPermissionsAsync();
    if (foreground.status !== 'granted') throw new Error('Permiso de ubicación denegado');

    const background = await Location.requestBackgroundPermissionsAsync().catch(() => null);
    if (background?.status === 'granted' && (await TaskManager.isAvailableAsync())) {
      await Location.startLocationUpdatesAsync(BACKGROUND_LOCATION_TASK, {
        accuracy: Location.LocationAccuracy.High,
        timeInterval: 5_000,
        distanceInterval: 10,
        // El SO agrupa lecturas y despierta la app con menos frecuencia: ahorro de batería.
        deferredUpdatesInterval: 30_000,
        pausesUpdatesAutomatically: false,
        activityType: Location.LocationActivityType.AutomotiveNavigation,
        showsBackgroundLocationIndicator: true,
        foregroundService: {
          notificationTitle: 'Turno activo',
          notificationBody: 'Registrando la ubicación del vehículo',
          notificationColor: '#0ea5e9',
        },
      });
      this.backgroundStarted = true;
      return;
    }

    this.watch = await Location.watchPositionAsync(
      { accuracy: Location.LocationAccuracy.High, timeInterval: 5_000, distanceInterval: 10 },
      (loc) => onFix(toFix(loc)),
    );
  }

  async stop(): Promise<void> {
    this.watch?.remove();
    this.watch = null;
    if (this.backgroundStarted && (await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK))) {
      await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
    }
    this.backgroundStarted = false;
  }
}
