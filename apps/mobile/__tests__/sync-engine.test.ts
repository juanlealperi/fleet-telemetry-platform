import { SyncEngine } from '../src/application/sync-engine';
import { FakeClock, FakeConnectivity, InMemoryOutbox, makeEvent, ScriptedGateway, sequentialIds } from './fakes';

function setup({ online = true } = {}) {
  const outbox = new InMemoryOutbox();
  const gateway = new ScriptedGateway();
  const connectivity = new FakeConnectivity(online);
  const clock = new FakeClock();
  const engine = new SyncEngine(outbox, gateway, connectivity, clock, sequentialIds, 'device-test');
  return { outbox, gateway, connectivity, clock, engine };
}

async function seed(outbox: InMemoryOutbox, n: number) {
  for (let i = 0; i < n; i++) await outbox.append(makeEvent(i));
}

describe('SyncEngine (offline-first)', () => {
  it('sin red no intenta enviar y conserva todo en el outbox', async () => {
    const { outbox, gateway, engine } = setup({ online: false });
    await seed(outbox, 10);
    const report = await engine.flush('interval');
    expect(report.outcome).toBe('offline');
    expect(gateway.batches).toHaveLength(0);
    expect(outbox.count('pending')).toBe(10);
    expect(engine.getState().status).toBe('offline');
  });

  it('al reconectar sincroniza EN BLOQUE, en lotes de 100 y en orden cronológico', async () => {
    const { outbox, gateway, connectivity, engine } = setup({ online: false });
    await seed(outbox, 250);
    connectivity.set(true);
    const report = await engine.flush('connectivity');

    expect(report).toMatchObject({ outcome: 'drained', sent: 250, batches: 3 });
    expect(gateway.batches.map((b) => b.events.length)).toEqual([100, 100, 50]);
    const times = gateway.batches.flatMap((b) => b.events.map((e) => e.recordedAt));
    expect([...times].sort()).toEqual(times);
    expect(outbox.rows.size).toBe(0);
  });

  it('respeta Retry-After (503) y no reintenta antes de tiempo, ni siquiera al reconectar', async () => {
    const { outbox, gateway, clock, engine } = setup();
    await seed(outbox, 5);
    gateway.script.push(() => ({ kind: 'retryable', reason: 'HTTP 503', retryAfterMs: 30_000 }));

    expect((await engine.flush('interval')).outcome).toBe('retry-later');
    expect(outbox.count('pending')).toBe(5); // liberados de vuelta a pending, nada se pierde
    expect(engine.getState()).toMatchObject({ status: 'backoff', consecutiveFailures: 1 });

    clock.advance(10_000);
    expect((await engine.flush('connectivity')).outcome).toBe('skipped');
    expect(gateway.batches).toHaveLength(1);

    clock.advance(25_000);
    expect((await engine.flush('interval')).outcome).toBe('drained');
    expect(outbox.rows.size).toBe(0);
    expect(engine.getState().consecutiveFailures).toBe(0);
  });

  it('un error de red aplica backoff exponencial, pero recuperar la red lo anula', async () => {
    const { outbox, gateway, engine } = setup();
    await seed(outbox, 3);
    gateway.script.push(() => ({ kind: 'retryable', reason: 'network error' }));
    await engine.flush('interval');
    expect(engine.getState().nextAttemptAt).not.toBeNull();
    expect((await engine.flush('interval')).outcome).toBe('skipped');
    expect((await engine.flush('connectivity')).outcome).toBe('drained');
  });

  it('aceptación parcial: los rechazados van a dead y NO bloquean la cola', async () => {
    const { outbox, gateway, engine } = setup();
    await seed(outbox, 4);
    gateway.script.push((batch) => ({
      kind: 'accepted',
      acceptedIds: [batch.events[0]!.eventId, batch.events[2]!.eventId, batch.events[3]!.eventId],
      rejected: [{ index: 1, reason: 'lat: out of range' }],
    }));
    const report = await engine.flush('manual');
    expect(report).toMatchObject({ outcome: 'drained', sent: 3, rejected: 1 });
    expect(outbox.count('dead')).toBe(1);
    expect(outbox.count('pending')).toBe(0);
  });

  it('single-flight: disparos concurrentes comparten un único flush', async () => {
    const { outbox, gateway, engine } = setup();
    gateway.delayMs = 20;
    await seed(outbox, 50);
    const [a, b, c] = await Promise.all([engine.flush('interval'), engine.flush('threshold'), engine.flush('background')]);
    expect(a).toBe(b);
    expect(b).toBe(c);
    expect(gateway.batches).toHaveLength(1);
  });

  it('recupera eventos "en vuelo" si la app murió a mitad de envío (lease vencido)', async () => {
    const { outbox, clock, engine } = setup();
    await seed(outbox, 2);
    await outbox.claimBatch(100, 60_000, clock.now()); // simulamos un claim que nunca se confirmó
    expect((await engine.flush('interval')).sent).toBe(0);

    clock.advance(61_000);
    expect((await engine.flush('interval')).sent).toBe(2);
  });

  it('401 bloquea la sincronización sin martillar al servidor', async () => {
    const { outbox, gateway, engine } = setup();
    await seed(outbox, 2);
    gateway.script.push(() => ({ kind: 'fatal', status: 401, reason: 'Invalid device key' }));
    await engine.flush('interval');
    expect(engine.getState().status).toBe('blocked');
    expect((await engine.flush('interval')).outcome).toBe('skipped');
    expect(outbox.count('pending')).toBe(2);
  });
});
