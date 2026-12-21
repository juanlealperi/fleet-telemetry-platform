"use client";

import type { Alert, VehicleView } from "@fleet/contracts";
import { displayStatus, stoppedMinutes } from "@/lib/vehicle-display";

interface Props {
  vehicles: VehicleView[];
  alerts: Alert[];
  now: number;
}

export function KpiBar({ vehicles, alerts, now }: Props) {
  const count = (pred: (v: VehicleView) => boolean) => vehicles.filter(pred).length;
  const kpis = [
    { label: "Vehículos", value: vehicles.length, tone: "text-slate-100" },
    { label: "En movimiento", value: count((v) => displayStatus(v, now) === "moving"), tone: "text-emerald-400" },
    { label: "Detenidos", value: count((v) => displayStatus(v, now) === "stopped"), tone: "text-amber-400" },
    { label: "Sin señal", value: count((v) => displayStatus(v, now) === "offline"), tone: "text-slate-400" },
    {
      label: "Detenidos >20 min en zona crítica",
      value: count((v) => displayStatus(v, now) === "stopped" && v.zoneIds.length > 0 && (stoppedMinutes(v, now) ?? 0) >= 20),
      tone: "text-red-400",
    },
    {
      label: "Alertas (60 min)",
      value: alerts.filter((a) => now - Date.parse(a.triggeredAt) < 3_600_000).length,
      tone: "text-orange-300",
    },
  ];
  return (
    <div className="grid grid-cols-3 gap-2 lg:grid-cols-6">
      {kpis.map((k) => (
        <div key={k.label} className="rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2">
          <div className={`text-2xl font-semibold tabular-nums ${k.tone}`}>{k.value}</div>
          <div className="text-[11px] uppercase tracking-wide text-slate-400">{k.label}</div>
        </div>
      ))}
    </div>
  );
}
