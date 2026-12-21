import { useState } from 'react';
import { ScrollView, Switch, Text, TextInput, View, StyleSheet } from 'react-native';
import type { LocationSource } from '../application/ports';
import type { SyncStatus } from '../application/sync-engine';
import type { Container } from '../di/container';
import { Button, Card, colors, Dot, Metric, styles } from './components/ui';
import { useOnline, useOutboxStats, useSyncState, useTicker, useTrackingState } from './hooks/use-driver-app';

const SYNC_LABEL: Record<SyncStatus, { text: string; color: string }> = {
  idle: { text: 'Al día', color: colors.green },
  syncing: { text: 'Sincronizando…', color: colors.sky },
  offline: { text: 'Sin red: guardando local', color: colors.amber },
  backoff: { text: 'Reintento programado', color: colors.amber },
  blocked: { text: 'Bloqueado (revisar credenciales)', color: colors.red },
};

const ago = (ms: number | null, now: number) => (ms === null ? '—' : `hace ${Math.max(0, Math.round((now - ms) / 1000))} s`);

export function DriverScreen({ container }: { container: Container }) {
  const sync = useSyncState(container);
  const tracking = useTrackingState(container);
  const online = useOnline(container);
  const stats = useOutboxStats(container, `${sync.totals.batches}-${tracking.recorded}`);
  const now = useTicker();
  const [identity, setIdentity] = useState(() => container.settings.identity());
  const [source, setSource] = useState<LocationSource['kind']>('simulated');
  const [simOffline, setSimOffline] = useState(container.connectivity.isSimulatedOffline());

  const toggleShift = async () => {
    if (tracking.tracking) return container.tracking.stop();
    container.settings.setIdentity(identity);
    setIdentity(container.settings.identity());
    await container.tracking.start(source);
  };

  const toggleSimOffline = (value: boolean) => {
    container.connectivity.setSimulatedOffline(value);
    setSimOffline(value);
  };

  const syncLabel = SYNC_LABEL[sync.status];
  const retryIn = sync.nextAttemptAt ? Math.max(0, Math.ceil((sync.nextAttemptAt - now) / 1000)) : null;
  const fix = tracking.lastFix;

  return (
    <ScrollView style={{ backgroundColor: colors.bg }} contentContainerStyle={local.container}>
      <View>
        <Text style={local.title}>Fleet Driver</Text>
        <Text style={styles.muted}>Dispositivo {container.deviceId.slice(0, 18)}…</Text>
      </View>

      <Card title="Turno">
        <View style={styles.row}>
          <TextInput
            style={[local.input, { flex: 1 }]}
            value={identity.vehicleId}
            editable={!tracking.tracking}
            autoCapitalize="characters"
            onChangeText={(vehicleId) => setIdentity((i) => ({ ...i, vehicleId }))}
            placeholder="Vehículo (TRK-900)"
            placeholderTextColor={colors.slate}
          />
          <TextInput
            style={[local.input, { flex: 1 }]}
            value={identity.driverId}
            editable={!tracking.tracking}
            autoCapitalize="characters"
            onChangeText={(driverId) => setIdentity((i) => ({ ...i, driverId }))}
            placeholder="Conductor"
            placeholderTextColor={colors.slate}
          />
        </View>
        <View style={styles.row}>
          <Text style={[styles.text, { flex: 1 }]}>Fuente: {source === 'gps' ? 'GPS real' : 'Ruta simulada'}</Text>
          <Switch
            value={source === 'gps'}
            disabled={tracking.tracking}
            onValueChange={(v) => setSource(v ? 'gps' : 'simulated')}
          />
        </View>
        <Button
          testID="shift-button"
          title={tracking.tracking ? 'Finalizar turno' : 'Iniciar turno'}
          color={tracking.tracking ? colors.red : colors.green}
          onPress={() => void toggleShift()}
        />
        {tracking.lastError && <Text style={[styles.muted, { color: colors.amber }]}>{tracking.lastError}</Text>}
      </Card>

      <Card
        title="Conectividad"
        right={
          <View style={styles.row}>
            <Dot color={online ? colors.green : colors.red} />
            <Text style={styles.text}>{online ? 'En línea' : 'Sin conexión'}</Text>
          </View>
        }
      >
        <View style={styles.row}>
          <Text style={[styles.text, { flex: 1 }]}>Simular pérdida de red</Text>
          <Switch testID="sim-offline" value={simOffline} onValueChange={toggleSimOffline} />
        </View>
      </Card>

      <Card title="Outbox local (SQLite)">
        <View style={styles.row}>
          <Metric label="Pendientes" value={stats?.pending ?? '—'} color={stats?.pending ? colors.amber : colors.text} />
          <Metric label="En vuelo" value={stats?.inflight ?? '—'} />
          <Metric label="Rechazados" value={stats?.dead ?? '—'} color={stats?.dead ? colors.red : colors.text} />
        </View>
        <Text style={styles.muted}>
          {stats?.oldestPendingAt
            ? `Pendiente más antiguo: ${ago(Date.parse(stats.oldestPendingAt), now)}`
            : 'Nada pendiente: todo sincronizado'}
        </Text>
      </Card>

      <Card
        title="Sincronización"
        right={
          <View style={styles.row}>
            <Dot color={syncLabel.color} />
            <Text style={styles.text}>{syncLabel.text}</Text>
          </View>
        }
      >
        <View style={styles.row}>
          <Metric label="Enviados" value={sync.totals.sent} color={colors.green} />
          <Metric label="Lotes" value={sync.totals.batches} />
          <Metric label="Rechazados" value={sync.totals.rejected} />
        </View>
        <Text style={styles.muted}>Última sincronización: {ago(sync.lastSyncAt, now)}</Text>
        {retryIn !== null && sync.status === 'backoff' && (
          <Text style={[styles.muted, { color: colors.amber }]}>
            Reintento en {retryIn} s (intentos fallidos: {sync.consecutiveFailures})
          </Text>
        )}
        {sync.lastError && <Text style={[styles.muted, { color: colors.amber }]}>Último error: {sync.lastError}</Text>}
        <Button title="Sincronizar ahora" onPress={() => void container.syncEngine.flush('manual')} disabled={!online} />
      </Card>

      <Card title="Última posición">
        {fix ? (
          <>
            <Text style={styles.text}>
              {fix.latitude.toFixed(5)}, {fix.longitude.toFixed(5)}
            </Text>
            <Text style={styles.muted}>
              {fix.speed !== null && fix.speed >= 0 ? `${Math.round(fix.speed * 3.6)} km/h` : 'velocidad —'} · precisión{' '}
              {fix.accuracy ? `${Math.round(fix.accuracy)} m` : '—'} · {ago(fix.timestamp, now)}
            </Text>
          </>
        ) : (
          <Text style={styles.muted}>Inicia el turno para registrar posiciones.</Text>
        )}
        <Text style={styles.muted}>
          Registradas: {tracking.recorded} · Descartadas (baja precisión): {tracking.discarded}
        </Text>
      </Card>

      <Text style={[styles.muted, { textAlign: 'center' }]}>
        Offline-first: cada coordenada se guarda primero en SQLite y se envía en lotes al recuperar la red.
      </Text>
    </ScrollView>
  );
}

const local = StyleSheet.create({
  container: { padding: 16, gap: 12, paddingTop: 56, paddingBottom: 40 },
  title: { color: colors.text, fontSize: 26, fontWeight: '800' },
  input: {
    backgroundColor: colors.bg,
    color: colors.text,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 15,
  },
});
