import { z } from 'zod';

/**
 * Valida variables de entorno al arrancar (fail fast). Un servicio mal configurado debe morir
 * en el deploy, no en la primera petición en producción.
 */
export function loadConfig<S extends z.ZodType>(schema: S, env: NodeJS.ProcessEnv = process.env): z.infer<S> {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Configuración inválida:\n${details}`);
  }
  return parsed.data;
}

/** Lista separada por comas -> string[] (p. ej. KAFKA_BROKERS=kafka:9092,kafka2:9092). */
export const csv = z
  .string()
  .min(1)
  .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean));
