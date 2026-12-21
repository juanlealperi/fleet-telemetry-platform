"use client";

import { useEffect, useState } from "react";

/**
 * Reloj que re-renderiza cada `intervalMs` (para derivar "sin señal" y "hace X min" en vivo).
 * La lectura de Date.now() ocurre en un efecto: el prerender no debe congelar una hora "de build".
 */
export function useNow(intervalMs = 15_000): number {
  const [now, setNow] = useState(0);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const id = setInterval(tick, intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
