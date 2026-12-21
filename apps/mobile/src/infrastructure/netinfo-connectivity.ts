import NetInfo, { type NetInfoState } from '@react-native-community/netinfo';
import type { ConnectivityMonitor } from '../application/ports';

/**
 * Conectividad real (NetInfo) + interruptor de "sin red simulado" para demostrar el modo offline
 * sin tener que activar el modo avión del dispositivo durante la sustentación.
 */
export class NetInfoConnectivityMonitor implements ConnectivityMonitor {
  private networkOnline = true;
  private simulatedOffline = false;
  private readonly listeners = new Set<(online: boolean) => void>();
  private unsubscribe: (() => void) | null = null;

  start(): void {
    this.unsubscribe ??= NetInfo.addEventListener((state: NetInfoState) => {
      // isInternetReachable puede ser null mientras se determina: solo `false` cuenta como sin internet.
      this.update(() => (this.networkOnline = state.isConnected === true && state.isInternetReachable !== false));
    });
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  isOnline(): boolean {
    return this.networkOnline && !this.simulatedOffline;
  }

  isSimulatedOffline(): boolean {
    return this.simulatedOffline;
  }

  setSimulatedOffline(value: boolean): void {
    this.update(() => (this.simulatedOffline = value));
  }

  subscribe(listener: (online: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private update(mutate: () => void): void {
    const before = this.isOnline();
    mutate();
    const after = this.isOnline();
    if (before !== after) this.listeners.forEach((l) => l(after));
  }
}
