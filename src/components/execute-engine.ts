"use client";
import { useSyncExternalStore } from "react";
import type { ExecEngine } from "@/lib/execute";

// Where Execute's engine (T3's server on this computer) stands, from /api/execute/events: one stream for the page
// and the frame, which stays open while either listens. Opening it starts the engine.
let engine: ExecEngine | null = null;
let source: EventSource | null = null;
const listeners = new Set<() => void>();

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  if (!source) {
    source = new EventSource("/api/execute/events");
    source.addEventListener("engine", (e) => {
      engine = JSON.parse((e as MessageEvent).data) as ExecEngine;
      for (const listener of listeners) listener();
    });
  }
  return () => {
    listeners.delete(onChange);
    if (listeners.size) return;
    source?.close();
    source = null;
  };
}

/** The engine's state, null until the server first says. */
export function useEngine(): ExecEngine | null {
  return useSyncExternalStore(subscribe, () => engine, () => null);
}
