import type { ConfigContext, ExpoConfig } from 'expo/config';

/**
 * Configuración dinámica por entorno sobre app.json.
 * APP_ENV=production (lo fija el pipeline de release) desactiva el tráfico HTTP en claro de Android,
 * que solo se permite en desarrollo para hablar con los servicios locales.
 */
export default ({ config }: ConfigContext): ExpoConfig => {
  const isProduction = process.env.APP_ENV === 'production';
  const plugins = (config.plugins ?? []).map((plugin) =>
    Array.isArray(plugin) && plugin[0] === 'expo-build-properties'
      ? ['expo-build-properties', { android: { usesCleartextTraffic: !isProduction } }]
      : plugin,
  );
  // BUILD_NUMBER lo inyecta CI (github.run_number): versionCode/buildNumber monotónicos sin commits manuales.
  const buildNumber = process.env.BUILD_NUMBER;
  return {
    ...config,
    name: config.name ?? 'Fleet Driver',
    slug: config.slug ?? 'fleet-driver',
    ios: { ...config.ios, ...(buildNumber ? { buildNumber } : {}) },
    android: { ...config.android, ...(buildNumber ? { versionCode: Number(buildNumber) } : {}) },
    plugins,
    extra: { ...config.extra, appEnv: process.env.APP_ENV ?? 'development' },
  } as ExpoConfig;
};
