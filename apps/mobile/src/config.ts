import { Platform } from 'react-native';

// El emulador de Android expone el host en 10.0.2.2; el simulador de iOS comparte localhost.
const defaultIngestUrl = Platform.OS === 'android' ? 'http://10.0.2.2:4001' : 'http://localhost:4001';

/**
 * Configuración por variables EXPO_PUBLIC_* (se inyectan en build; ver eas/fastlane).
 * NOTA de seguridad: la clave compartida de dispositivo es solo para el MVP. En producción cada
 * dispositivo se enrola y recibe una credencial propia (guardada en expo-secure-store / Keychain).
 */
export const appConfig = {
  ingestUrl: process.env.EXPO_PUBLIC_INGEST_URL ?? defaultIngestUrl,
  deviceKey: process.env.EXPO_PUBLIC_DEVICE_KEY ?? 'dev-device-key',
  syncIntervalMs: 30_000,
  syncThreshold: 20,
  maxOutboxRows: 50_000,
} as const;
