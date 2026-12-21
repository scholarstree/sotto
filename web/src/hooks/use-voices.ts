"use client";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";
import type { Voice } from "@/lib/types";

export function useVoices() {
  const [voices, setVoices] = useState<Voice[]>([]);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    try {
      setVoices(await api.voices());
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);
  return { voices, loading, refresh, setVoices };
}
