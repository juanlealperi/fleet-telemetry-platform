/**
 * Backoff exponencial con "full jitter" (AWS Architecture Blog). Cuando una zona entera recupera
 * cobertura, miles de dispositivos reconectan a la vez: el jitter reparte los reintentos y evita
 * una avalancha sincronizada sobre la API de ingesta.
 */
export function backoffDelayMs(
  consecutiveFailures: number,
  { baseMs = 2_000, maxMs = 5 * 60_000 }: { baseMs?: number; maxMs?: number } = {},
  random: () => number = Math.random,
): number {
  const ceiling = Math.min(maxMs, baseMs * 2 ** Math.max(0, consecutiveFailures - 1));
  return Math.max(baseMs / 2, Math.floor(random() * ceiling));
}
