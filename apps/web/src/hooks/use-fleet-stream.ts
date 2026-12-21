"use client";

import type { Alert, FleetStreamEvent, VehicleView } from "@fleet/contracts";
import { useEffect, useReducer } from "react";
import { FLEET_API_URL } from "@/lib/fleet-api";

export type ConnectionState = "connecting" | "live" | "reconnecting";

export interface FleetStreamState {
  vehicles: Record<string, VehicleView>;
  alerts: Alert[];
  connection: ConnectionState;
  lastEventAt: number | null;
  eventsReceived: number;
}

type Action = { type: "event"; event: FleetStreamEvent } | { type: "connection"; state: ConnectionState };

const MAX_ALERTS = 100;

function mergeAlerts(current: Alert[], incoming: Alert[]): Alert[] {
  // Idempotente: el backend puede re-entregar alertas (at-least-once); se deduplican por alertId.
  const seen = new Set(current.map((a) => a.alertId));
  const fresh = incoming.filter((a) => !seen.has(a.alertId));
  return fresh.length ? [...fresh, ...current].slice(0, MAX_ALERTS) : current;
}

function reducer(state: FleetStreamState, action: Action): FleetStreamState {
  if (action.type === "connection") return { ...state, connection: action.state };
  const { event } = action;
  const stamp = { lastEventAt: Date.now(), eventsReceived: state.eventsReceived + 1 };
  switch (event.type) {
    case "snapshot":
      return {
        ...state,
        ...stamp,
        vehicles: Object.fromEntries(event.vehicles.map((v) => [v.vehicleId, v])),
        alerts: mergeAlerts([], event.alerts),
      };
    case "vehicles": {
      const vehicles = { ...state.vehicles };
      for (const v of event.vehicles) {
        const prev = vehicles[v.vehicleId];
        if (!prev || prev.lastSeenAt <= v.lastSeenAt) vehicles[v.vehicleId] = v;
      }
      return { ...state, ...stamp, vehicles };
    }
    case "alert":
      return { ...state, ...stamp, alerts: mergeAlerts(state.alerts, [event.alert]) };
  }
}

const initialState: FleetStreamState = {
  vehicles: {},
  alerts: [],
  connection: "connecting",
  lastEventAt: null,
  eventsReceived: 0,
};

/**
 * Suscripción SSE al estado de la flota. EventSource reconecta solo (el servidor sugiere `retry: 3000`)
 * y cada reconexión recibe un snapshot completo, por lo que no hay que reconciliar huecos manualmente.
 */
export function useFleetStream(): FleetStreamState {
  const [state, dispatch] = useReducer(reducer, initialState);

  useEffect(() => {
    const source = new EventSource(`${FLEET_API_URL}/v1/stream`);
    const handle = (e: MessageEvent<string>) => {
      try {
        dispatch({ type: "event", event: JSON.parse(e.data) as FleetStreamEvent });
      } catch {
        /* mensaje corrupto: se ignora, el siguiente snapshot corrige */
      }
    };
    source.addEventListener("snapshot", handle);
    source.addEventListener("vehicles", handle);
    source.addEventListener("alert", handle);
    source.onopen = () => dispatch({ type: "connection", state: "live" });
    source.onerror = () => dispatch({ type: "connection", state: "reconnecting" });
    return () => source.close();
  }, []);

  return state;
}
