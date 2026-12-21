"use client";

import type { CriticalZone } from "@fleet/contracts";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import { useFleetStream, type ConnectionState } from "@/hooks/use-fleet-stream";
import { useNow } from "@/hooks/use-now";
import { fetchZones } from "@/lib/fleet-api";
import { AgentChat } from "./agent-chat";
import { AlertsPanel } from "./alerts-panel";
import { KpiBar } from "./kpi-bar";
import { VehicleTable } from "./vehicle-table";

// Leaflet usa `window` al importarse: solo se carga en el navegador.
const FleetMap = dynamic(() => import("./fleet-map"), {
  ssr: false,
  loading: () => <div className="h-full w-full animate-pulse rounded-lg bg-slate-900" />,
});

const CONNECTION_BADGE: Record<ConnectionState, { label: string; className: string }> = {
  connecting: { label: "Conectando…", className: "bg-slate-700 text-slate-200" },
  live: { label: "En vivo (SSE)", className: "bg-emerald-600/30 text-emerald-300" },
  reconnecting: { label: "Reconectando…", className: "bg-amber-600/30 text-amber-200" },
};

export function Dashboard() {
  const stream = useFleetStream();
  const now = useNow(10_000);
  const [zones, setZones] = useState<CriticalZone[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetchZones(controller.signal).then(setZones).catch(() => undefined);
    return () => controller.abort();
  }, []);

  const vehicles = useMemo(() => Object.values(stream.vehicles), [stream.vehicles]);
  const badge = CONNECTION_BADGE[stream.connection];

  return (
    <div className="flex h-dvh flex-col gap-3 bg-slate-950 p-3 text-slate-200">
      <header className="flex flex-wrap items-center gap-3">
        <div className="mr-auto">
          <h1 className="text-lg font-semibold text-white">Fleet Ops · Portal de monitoreo</h1>
          <p className="text-xs text-slate-400">Telemetría en tiempo real · Kafka → TimescaleDB → SSE</p>
        </div>
        <span className={`rounded-full px-3 py-1 text-xs font-medium ${badge.className}`}>{badge.label}</span>
        <span className="text-xs text-slate-500 tabular-nums">{stream.eventsReceived} eventos</span>
      </header>

      <KpiBar vehicles={vehicles} alerts={stream.alerts} now={now} />

      <main className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-3">
        <div className="flex min-h-0 flex-col gap-3 lg:col-span-2">
          <div className="min-h-[320px] flex-[3]">
            <FleetMap vehicles={vehicles} zones={zones} selectedId={selectedId} onSelect={setSelectedId} now={now} />
          </div>
          <div className="flex min-h-[200px] flex-[2] flex-col">
            <VehicleTable vehicles={vehicles} now={now} selectedId={selectedId} onSelect={setSelectedId} />
          </div>
        </div>
        <div className="flex min-h-0 flex-col gap-3">
          <div className="flex min-h-[220px] flex-[2] flex-col">
            <AlertsPanel alerts={stream.alerts} now={now} onSelect={setSelectedId} />
          </div>
          <div className="flex min-h-[320px] flex-[3] flex-col">
            <AgentChat />
          </div>
        </div>
      </main>
    </div>
  );
}
