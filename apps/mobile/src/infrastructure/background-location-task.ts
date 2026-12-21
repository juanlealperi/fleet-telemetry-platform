import type { LocationObject } from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { getContainer } from '../di/container';
import { BACKGROUND_LOCATION_TASK, toFix } from './expo-location-source';

/**
 * Debe definirse en el ámbito global del módulo (importado desde index.ts antes de registrar la app):
 * en Android el SO puede despertar SOLO el runtime JS (headless) para entregar ubicaciones.
 * Cada lectura se persiste en el outbox y se intenta un flush oportunista.
 */
TaskManager.defineTask<{ locations: LocationObject[] }>(BACKGROUND_LOCATION_TASK, async ({ data, error }) => {
  if (error || !data?.locations?.length) return;
  const container = await getContainer();
  for (const location of data.locations) {
    await container.tracking.handleFix(toFix(location));
  }
  await container.syncEngine.flush('background');
});
