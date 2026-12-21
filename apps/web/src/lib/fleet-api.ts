import type { ChatResponse, ChatTurn, CriticalZone } from "@fleet/contracts";

export const FLEET_API_URL = process.env.NEXT_PUBLIC_FLEET_API_URL ?? "http://localhost:4000";

export async function fetchZones(signal?: AbortSignal): Promise<CriticalZone[]> {
  const res = await fetch(`${FLEET_API_URL}/v1/zones`, { signal });
  if (!res.ok) throw new Error(`zones ${res.status}`);
  return res.json();
}

export async function askAgent(message: string, history: ChatTurn[]): Promise<ChatResponse> {
  const res = await fetch(`${FLEET_API_URL}/v1/agent/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message, history: history.slice(-10) }),
  });
  if (!res.ok) throw new Error(`agent ${res.status}`);
  return res.json();
}

export const OFFLINE_AFTER_MS = 5 * 60_000;
