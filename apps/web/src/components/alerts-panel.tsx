"use client";

import type { Alert } from "@fleet/contracts";
import { timeAgo } from "@/lib/vehicle-display";

const SEVERITY_STYLE: Record<Alert["severity"], string> = {
  critical: "border-red-500/60 bg-red-500/10 text-red-200",
  warning: "border-amber-500/60 bg-amber-500/10 text-amber-100",
  info: "border-sky-500/60 bg-sky-500/10 text-sky-100",
};

const TYPE_LABEL: Record<Alert["type"], string> = {
  STOPPED_IN_CRITICAL_ZONE: "Detención en zona crítica",
  SPEEDING: "Exceso de velocidad",
};

export function AlertsPanel({ alerts, now, onSelect }: { alerts: Alert[]; now: number; onSelect: (id: string) => void }) {
  return (
    <section className="flex min-h-0 flex-col rounded-lg border border-slate-800 bg-slate-900/70">
      <header className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
        <h2 className="text-sm font-semibold text-slate-200">Alertas en tiempo real</h2>
        <span className="text-xs text-slate-500">{alerts.length}</span>
      </header>
      <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2" aria-live="polite">
        {alerts.length === 0 && <li className="p-3 text-sm text-slate-500">Sin alertas por ahora.</li>}
        {alerts.map((a) => (
          <li key={a.alertId}>
            <button
              onClick={() => onSelect(a.vehicleId)}
              className={`w-full rounded-md border-l-4 px-3 py-2 text-left text-sm transition hover:brightness-125 ${SEVERITY_STYLE[a.severity]}`}
            >
              <div className="flex justify-between gap-2 text-[11px] uppercase tracking-wide opacity-80">
                <span>{TYPE_LABEL[a.type]}</span>
                <span>{timeAgo(a.triggeredAt, now)}</span>
              </div>
              <div>{a.message}</div>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
