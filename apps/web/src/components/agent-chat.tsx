"use client";

import type { ChatResponse, ChatTurn } from "@fleet/contracts";
import { Fragment, useRef, useState, type FormEvent, type ReactNode } from "react";
import { askAgent } from "@/lib/fleet-api";

interface Message extends ChatTurn {
  meta?: Pick<ChatResponse, "provider" | "toolCalls" | "degraded">;
}

const SUGGESTIONS = [
  "¿Qué vehículos llevan detenidos más de 20 minutos en zonas críticas?",
  "¿Qué vehículos están sin señal?",
  "Dame un resumen de la flota",
  "¿Hubo excesos de velocidad en la última hora?",
];

/** Render mínimo y seguro de **negritas** y saltos de línea (sin dangerouslySetInnerHTML). */
function renderText(text: string): ReactNode {
  return text.split("\n").map((line, i) => (
    <Fragment key={i}>
      {line.split(/(\*\*[^*]+\*\*)/g).map((part, j) =>
        part.startsWith("**") && part.endsWith("**") ? <strong key={j}>{part.slice(2, -2)}</strong> : part,
      )}
      <br />
    </Fragment>
  ));
}

export function AgentChat() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  async function send(text: string) {
    const message = text.trim();
    if (!message || pending) return;
    const history: ChatTurn[] = messages.map(({ role, content }) => ({ role, content }));
    setMessages((m) => [...m, { role: "user", content: message }]);
    setInput("");
    setPending(true);
    try {
      const res = await askAgent(message, history);
      setMessages((m) => [...m, { role: "assistant", content: res.answer, meta: res }]);
    } catch {
      setMessages((m) => [
        ...m,
        { role: "assistant", content: "No pude contactar al servicio. Intenta de nuevo.", meta: { provider: "fallback", toolCalls: [], degraded: true } },
      ]);
    } finally {
      setPending(false);
      requestAnimationFrame(() => listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" }));
    }
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void send(input);
  };

  return (
    <section className="flex min-h-0 flex-col rounded-lg border border-slate-800 bg-slate-900/70">
      <header className="border-b border-slate-800 px-3 py-2">
        <h2 className="text-sm font-semibold text-slate-200">Asistente de operaciones (IA)</h2>
      </header>
      <div ref={listRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-sm">
        {messages.length === 0 && (
          <div className="space-y-2">
            <p className="text-slate-400">Pregunta en lenguaje natural sobre el estado de la flota:</p>
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                onClick={() => void send(s)}
                className="block w-full rounded-md border border-slate-700 px-3 py-1.5 text-left text-slate-300 hover:bg-slate-800"
              >
                {s}
              </button>
            ))}
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={m.role === "user" ? "ml-8 rounded-lg bg-sky-600/30 px-3 py-2" : "mr-4 rounded-lg bg-slate-800 px-3 py-2"}>
            <div className="leading-relaxed text-slate-100">{renderText(m.content)}</div>
            {m.meta && (
              <div className="mt-1.5 flex flex-wrap gap-1 text-[10px] text-slate-400">
                <span className="rounded bg-slate-700 px-1.5">{m.meta.provider}</span>
                {m.meta.degraded && <span className="rounded bg-amber-600/40 px-1.5 text-amber-200">degradado</span>}
                {m.meta.toolCalls.map((t, j) => (
                  <span key={j} className="rounded bg-slate-700/60 px-1.5 font-mono">
                    {t.name}
                  </span>
                ))}
              </div>
            )}
          </div>
        ))}
        {pending && <div className="mr-4 animate-pulse rounded-lg bg-slate-800 px-3 py-2 text-slate-400">Consultando la flota…</div>}
      </div>
      <form onSubmit={onSubmit} className="flex gap-2 border-t border-slate-800 p-2">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ej: ¿Dónde está TRK-007?"
          maxLength={2000}
          className="flex-1 rounded bg-slate-800 px-3 py-1.5 text-sm text-slate-100 outline-none focus:ring-1 focus:ring-sky-500"
        />
        <button disabled={pending || !input.trim()} className="rounded bg-sky-600 px-3 text-sm font-medium text-white disabled:opacity-40">
          Enviar
        </button>
      </form>
    </section>
  );
}
