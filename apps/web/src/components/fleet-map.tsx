"use client";

import "leaflet/dist/leaflet.css";
import type { CriticalZone, VehicleView } from "@fleet/contracts";
import { useEffect } from "react";
import { Circle, CircleMarker, MapContainer, Popup, TileLayer, Tooltip, useMap } from "react-leaflet";
import { displayStatus, STATUS_COLOR, STATUS_LABEL, stoppedMinutes, timeAgo } from "@/lib/vehicle-display";

interface Props {
  vehicles: VehicleView[];
  zones: CriticalZone[];
  selectedId: string | null;
  onSelect: (vehicleId: string) => void;
  now: number;
}

function FlyToSelected({ vehicle }: { vehicle: VehicleView | undefined }) {
  const map = useMap();
  useEffect(() => {
    if (vehicle) map.flyTo([vehicle.lat, vehicle.lng], Math.max(map.getZoom(), 14), { duration: 0.8 });
    // Solo al cambiar la selección, no en cada actualización de posición.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vehicle?.vehicleId, map]);
  return null;
}

/**
 * Mapa con renderizado en canvas (`preferCanvas`): miles de CircleMarkers sin crear un nodo DOM por
 * vehículo, clave para flotas grandes.
 */
export default function FleetMap({ vehicles, zones, selectedId, onSelect, now }: Props) {
  const selected = vehicles.find((v) => v.vehicleId === selectedId);
  return (
    <MapContainer center={[4.66, -74.1]} zoom={12} preferCanvas className="h-full w-full rounded-lg" scrollWheelZoom>
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
        className="fleet-dark-tiles"
      />
      {zones.map((z) => (
        <Circle
          key={z.zoneId}
          center={[z.center.lat, z.center.lng]}
          radius={z.radiusM}
          pathOptions={{ color: "#ef4444", weight: 1, fillOpacity: 0.12, dashArray: "4 4" }}
        >
          <Tooltip direction="top">Zona crítica: {z.name}</Tooltip>
        </Circle>
      ))}
      {vehicles.map((v) => {
        const status = displayStatus(v, now);
        const minutes = stoppedMinutes(v, now);
        const critical = status === "stopped" && v.zoneIds.length > 0 && (minutes ?? 0) >= 20;
        const isSelected = v.vehicleId === selectedId;
        return (
          <CircleMarker
            key={v.vehicleId}
            center={[v.lat, v.lng]}
            radius={isSelected ? 10 : 6}
            pathOptions={{
              color: critical ? "#ef4444" : isSelected ? "#ffffff" : STATUS_COLOR[status],
              weight: critical || isSelected ? 3 : 1,
              fillColor: STATUS_COLOR[status],
              fillOpacity: 0.9,
            }}
            eventHandlers={{ click: () => onSelect(v.vehicleId) }}
          >
            <Popup>
              <div className="text-sm">
                <strong>{v.vehicleId}</strong> {v.driverId ? `· ${v.driverId}` : ""}
                <br />
                {STATUS_LABEL[status]}
                {status === "moving" ? ` · ${Math.round(v.speedKmh)} km/h` : ""}
                {minutes !== null && status === "stopped" ? ` · ${minutes} min` : ""}
                <br />
                {v.zoneIds.length ? `Zona crítica: ${v.zoneIds.join(", ")}` : "Fuera de zonas críticas"}
                <br />
                Última señal {timeAgo(v.lastSeenAt, now)} · Batería {v.batteryPct ?? "–"}%
              </div>
            </Popup>
          </CircleMarker>
        );
      })}
      <FlyToSelected vehicle={selected} />
    </MapContainer>
  );
}
