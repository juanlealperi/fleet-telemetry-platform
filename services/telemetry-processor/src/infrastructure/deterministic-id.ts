import { createHash } from 'node:crypto';

/** Namespace UUID propio de la plataforma para ids derivados (RFC 9562, UUIDv5). */
const NAMESPACE = Buffer.from('6f1d2a4e9b3c4d8e8a7f0c1b2d3e4f50', 'hex');

/** UUIDv5 (SHA-1, determinista): el mismo nombre siempre produce el mismo UUID. */
export function uuidV5(name: string): string {
  const hash = createHash('sha1').update(NAMESPACE).update(name).digest();
  const bytes = hash.subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50; // versión 5
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // variante RFC 4122
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export const deterministicAlertId = (sourceEventId: string, type: string) => uuidV5(`alert:${type}:${sourceEventId}`);
