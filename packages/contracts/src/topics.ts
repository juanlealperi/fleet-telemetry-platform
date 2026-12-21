/**
 * Catálogo de tópicos Kafka. Versionados en el nombre (`.v1`) para permitir evolución de
 * esquemas sin romper consumidores existentes.
 */
export const Topics = {
  /** Posiciones crudas validadas. key = vehicleId. Retención por tiempo. */
  TelemetryPositions: 'telemetry.positions.v1',
  /** Mensajes que no pudieron procesarse (esquema inválido, poison pills). */
  TelemetryPositionsDlq: 'telemetry.positions.dlq.v1',
  /** Último estado por vehículo. cleanup.policy=compact, key = vehicleId. */
  VehicleState: 'fleet.vehicle-state.v1',
  /** Alertas de negocio. key = vehicleId. */
  Alerts: 'fleet.alerts.v1',
} as const;

export type TopicName = (typeof Topics)[keyof typeof Topics];
