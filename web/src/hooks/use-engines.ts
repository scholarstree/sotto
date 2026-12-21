"use client";
import { useEngineStatus } from "@/hooks/use-engine-status";

/** Engines from engines.json with live status; `online` filters to ones that answer /health. */
export function useEngines() {
  const status = useEngineStatus(5000);
  const engines = status?.engines ?? [];
  return { engines, online: engines.filter((e) => e.status === "ok"), loaded: !!status };
}
