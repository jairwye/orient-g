"use client";

import { useCallback, useEffect, useState } from "react";
import { getAuthHeaders } from "../../lib/auth";
import type { OverviewPayload, ProfitDriversPayload, ProjectAccountingPayload, ProjectDetailPayload } from "./types";

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, {
      cache: "no-store",
      credentials: "include",
      headers: getAuthHeaders(),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function useBusinessData<T>(url: string) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(() => {
    setLoading(true);
    fetchJson<T>(url)
      .then(setData)
      .finally(() => setLoading(false));
  }, [url]);

  useEffect(() => {
    reload();
  }, [reload]);

  return { data, loading, reload };
}

export function useOverview() {
  return useBusinessData<OverviewPayload>("/api/business-analysis/overview");
}

export function useProfitDrivers() {
  return useBusinessData<ProfitDriversPayload>("/api/business-analysis/profit-drivers");
}

export function useProjectAccounting() {
  return useBusinessData<ProjectAccountingPayload>("/api/business-analysis/project-accounting");
}

export function useProjectDetail(project: string | null) {
  const [data, setData] = useState<ProjectDetailPayload | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!project) {
      setData(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    fetchJson<ProjectDetailPayload>(`/api/business-analysis/project-detail?project=${encodeURIComponent(project)}`)
      .then((d) => {
        if (!cancelled) setData(d);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [project]);

  return { data, loading };
}
