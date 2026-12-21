"use client";

import type { VehicleStatus, VehicleView } from "@fleet/contracts";
import { useMemo, useState } from "react";
import { displayStatus, STATUS_COLOR, STATUS_LABEL, stoppedMinutes, timeAgo } from "@/lib/vehicle-display";

const FILTERS: (VehicleStatus | "all")[] = ["all", "moving", "stopped", "offline"];

interface Props {
  vehicles: VehicleView[];
  now: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export function VehicleTable({ vehicles, now, selectedId, onSelect }: Props) {
  const [filter, setFilter] = useState<VehicleStatus | "all">("all");
  const [query, setQuery] = useState("");

  const rows = useMemo(() => {
    const q = query.trim().toUpperCase();
    return vehicles
      .map((v) => ({ v, status: displayStatus(v, now), minutes: stoppedMinutes(v, now) }))
      .filter((r) => (filter === "all" || r.status === filter) && (!q || r.v.vehicleId.includes(q)))
      .sort((a, b) => (b.minutes ?? -1) - (a.minutes ?? -1) || a.v.vehicleId.localeCompare(b.v.vehicleId));
  }, [vehicles, now, filter, query]);

  return (
    <section className="flex min-h-0 flex-col rounded-lg border border-slate-800 bg-slate-900/70">
      <header className="flex flex-wrap items-center gap-2 border-b border-slate-800 px-3 py-2">
        <h2 className="mr-auto text-sm font-semibold text-slate-200">Vehículos ({rows.length})</h2>
        {FILTERS.map((f) => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            className={`rounded-full px-2 py-0.5 text-xs ${filter === f ? "bg-slate-200 text-slate-900" : "bg-slate-800 text-slate-300"}`}
          >
            {f === "all" ? "Todos" : STATUS_LABEL[f]}
          </button>
        ))}
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar TRK-…"
          className="w-28 rounded bg-slate-800 px-2 py-0.5 text-xs text-slate-200 outline-none focus:ring-1 focus:ring-slate-500"
        />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-slate-900 text-slate-400">
            <tr>
              <th className="px-3 py-1.5">Vehículo</th>
              <th className="px-3 py-1.5">Estado</th>
              <th className="px-3 py-1.5">Velocidad</th>
              <th className="px-3 py-1.5">Detenido</th>
              <th className="px-3 py-1.5">Zona crítica</th>
              <th className="px-3 py-1.5">Última señal</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ v, status, minutes }) => (
              <tr
                key={v.vehicleId}
                onClick={() => onSelect(v.vehicleId)}
                className={`cursor-pointer border-t border-slate-800/60 hover:bg-slate-800/60 ${selectedId === v.vehicleId ? "bg-slate-800" : ""}`}
              >
                <td className="px-3 py-1.5 font-mono text-slate-100">{v.vehicleId}</td>
                <td className="px-3 py-1.5">
                  <span className="mr-1.5 inline-block h-2 w-2 rounded-full" style={{ background: STATUS_COLOR[status] }} />
                  {STATUS_LABEL[status]}
                </td>
                <td className="px-3 py-1.5 tabular-nums">{status === "moving" ? `${Math.round(v.speedKmh)} km/h` : "–"}</td>
                <td className={`px-3 py-1.5 tabular-nums ${(minutes ?? 0) >= 20 ? "text-red-400" : ""}`}>
                  {minutes !== null ? `${minutes} min` : "–"}
                </td>
                <td className="px-3 py-1.5">{v.zoneIds.join(", ") || "–"}</td>
                <td className="px-3 py-1.5 text-slate-400">{timeAgo(v.lastSeenAt, now)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
