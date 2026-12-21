import { PositionEventSchema, type PositionEvent, type RejectedEvent } from '@fleet/contracts';

export interface PartitionedBatch {
  valid: PositionEvent[];
  rejected: RejectedEvent[];
  /** Eventos repetidos dentro del MISMO lote (mismo eventId). */
  inBatchDuplicates: number;
}

/** Tolerancia de reloj: un dispositivo no puede reportar posiciones del futuro. */
const MAX_CLOCK_SKEW_MS = 5 * 60_000;

/**
 * Regla de dominio pura: valida cada evento de forma independiente (aceptación parcial).
 * Un evento corrupto se rechaza de forma permanente con su motivo, sin envenenar el lote.
 */
export function partitionBatch(rawEvents: unknown[], now: Date): PartitionedBatch {
  const valid: PositionEvent[] = [];
  const rejected: RejectedEvent[] = [];
  const seen = new Set<string>();
  let inBatchDuplicates = 0;

  rawEvents.forEach((raw, index) => {
    const parsed = PositionEventSchema.safeParse(raw);
    if (!parsed.success) {
      rejected.push({
        index,
        eventId: extractEventId(raw),
        reason: parsed.error.issues.map((i) => `${i.path.join('.') || 'event'}: ${i.message}`).join('; '),
      });
      return;
    }
    const event = parsed.data;
    if (Date.parse(event.recordedAt) - now.getTime() > MAX_CLOCK_SKEW_MS) {
      rejected.push({ index, eventId: event.eventId, reason: 'recordedAt: timestamp in the future' });
      return;
    }
    if (seen.has(event.eventId)) {
      inBatchDuplicates++;
      return;
    }
    seen.add(event.eventId);
    valid.push(event);
  });

  return { valid, rejected, inBatchDuplicates };
}

function extractEventId(raw: unknown): string | null {
  if (raw && typeof raw === 'object' && 'eventId' in raw) {
    const id = (raw as { eventId: unknown }).eventId;
    return typeof id === 'string' ? id.slice(0, 64) : null;
  }
  return null;
}
