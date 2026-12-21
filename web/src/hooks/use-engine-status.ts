"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/client";
import type { EngineStatus } from "@/lib/types";

export function useEngineStatus(intervalMs = 5000) {
  const [status, setStatus] = useState<EngineStatus | null>(null);
  useEffect(() => {
    let alive = true;
    const tick = () =>
      api
        .status()
        .then((s) => alive && setStatus(s))
        .catch(() => alive && setStatus((p) => (p ? { ...p, status: "offline" } : null)));
    tick();
    const t = setInterval(tick, intervalMs);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [intervalMs]);
  return status;
}
