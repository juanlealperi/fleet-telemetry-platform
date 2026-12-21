import { Topics, type Alert, type VehicleState } from '@fleet/contracts';
import type { Kafka, Message, Producer } from 'kafkajs';
import type { FleetEventPublisher } from '../application/ports.js';

export class KafkaFleetPublisher implements FleetEventPublisher {
  private readonly producer: Producer;

  constructor(kafka: Kafka) {
    this.producer = kafka.producer({ idempotent: true, maxInFlightRequests: 1, allowAutoTopicCreation: false });
  }

  connect = () => this.producer.connect();
  disconnect = () => this.producer.disconnect();

  async publish(states: VehicleState[], alerts: Alert[]): Promise<void> {
    const topicMessages: { topic: string; messages: Message[] }[] = [];
    if (states.length) {
      // Tópico compactado: Kafka conserva el último estado por vehicleId.
      topicMessages.push({
        topic: Topics.VehicleState,
        messages: states.map((s) => ({ key: s.vehicleId, value: JSON.stringify(s) })),
      });
    }
    if (alerts.length) {
      topicMessages.push({
        topic: Topics.Alerts,
        messages: alerts.map((a) => ({ key: a.vehicleId, value: JSON.stringify(a), headers: { 'alert-id': a.alertId } })),
      });
    }
    if (topicMessages.length) await this.producer.sendBatch({ topicMessages, acks: -1 });
  }
}
