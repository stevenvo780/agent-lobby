import { getPaseoClient, useHosts } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createFleetDirectory, fleetPhase, type FleetDirectory, type FleetEntry, type HostState } from "./fleet-directory";
import { createFleetCache, mergeHosts, type HostInfo } from "./hosts-model";
import type { PaseoAgent, PaseoApi, PaseoWorkspace } from "./paseo-types";
import type { Directory } from "./use-directory";
import { workspaceFeedFor } from "./workspace-feed";

type HostSummary = { readonly serverId: string; readonly label: string; readonly status: HostInfo["status"] };
const NO_HOSTS: readonly HostSummary[] = [];
// An app older than the host list gives the plugin no `useHosts`: the Lobby then shows its own host only.
const useHostList: () => readonly HostSummary[] = typeof useHosts === "function" ? useHosts : () => NO_HOSTS;

export interface FleetDirectoryView extends Directory {
  /** Every configured host, connected or not, in the app's order. */
  hosts: readonly HostInfo[];
  /** agentId → its host's server ID. */
  hostOf: ReadonlyMap<string, string>;
  /** The API of the host an agent lives on. */
  apiFor: (agentId: string) => PaseoApi;
}

/** The borrowed API of an online host, or null when the app will not lend it right now. */
function borrow(serverId: string): PaseoApi | null {
  try {
    return getPaseoClient(serverId) as unknown as PaseoApi;
  } catch {
    return null;
  }
}

/**
 * The agents and workspaces of every host the app is connected to, merged,
 * each host followed on its own connection. The host this view belongs to
 * uses `paseo`, the API every other Lobby view on it shares, so its
 * subscriptions draw on the same budget.
 *
 * While `enabled` or `shown` is false nothing is held; a host that goes offline is let go
 * of and listed as away.
 */
export function useFleetDirectory(
  paseo: PaseoApi,
  current: { id: string; label: string },
  enabled: boolean,
  shown: boolean,
): FleetDirectoryView {
  const listed = useHostList();
  const hosts = useMemo<HostInfo[]>(
    () =>
      listed.length > 0
        ? listed.map((host) => ({ hostId: host.serverId, label: host.label, status: host.status }))
        : [{ hostId: current.id, label: current.label, status: "online" }],
    [listed, current.id, current.label],
  );
  // Kept as before while the same hosts are on the same connections: a status change elsewhere
  // starts nothing over.
  const lastEntries = useRef<FleetEntry<PaseoApi>[]>([]);
  const entries = useMemo<FleetEntry<PaseoApi>[]>(() => {
    // A view that does not span hosts borrows nobody's connection.
    const next = hosts.flatMap((host) => {
      if (!enabled || host.status !== "online") return [];
      const api = host.hostId === current.id ? paseo : borrow(host.hostId);
      return api ? [{ hostId: host.hostId, api }] : [];
    });
    const before = lastEntries.current;
    const same =
      before.length === next.length &&
      next.every((entry, index) => before[index]?.hostId === entry.hostId && before[index]?.api === entry.api);
    if (!same) lastEntries.current = next;
    return lastEntries.current;
  }, [enabled, hosts, current.id, paseo]);

  const [states, setStates] = useState<ReadonlyMap<string, HostState>>(() => new Map());
  const fleet = useRef<FleetDirectory<PaseoApi> | null>(null);
  const active = enabled && shown;
  useEffect(() => {
    if (!active) return;
    const mine = createFleetDirectory<PaseoApi>((api) => workspaceFeedFor(api), setStates);
    fleet.current = mine;
    return () => {
      mine.stop();
      if (fleet.current === mine) fleet.current = null;
    };
  }, [active]);
  useEffect(() => {
    if (active) fleet.current?.sync(entries);
  }, [active, entries]);

  const cache = useRef(createFleetCache());
  const merged = useMemo(() => {
    const order = new Map(hosts.map((host, index) => [host.hostId, index]));
    const directories = [...states]
      .filter(([hostId]) => order.has(hostId))
      .sort(([a], [b]) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
      .map(([hostId, state]) => ({ hostId, agents: state.agents, workspaces: state.workspaces }));
    return mergeHosts(directories, cache.current);
  }, [states, hosts]);
  // A merge that came out the same keeps the maps from before, so that nothing is laid out again.
  const last = useRef<{ agents: ReadonlyMap<string, PaseoAgent>; workspaces: ReadonlyMap<string, PaseoWorkspace> } | null>(null);
  const agents = sameEntries(last.current?.agents, merged.agents) ? last.current!.agents : merged.agents;
  const workspaces = sameEntries(last.current?.workspaces, merged.workspaces) ? last.current!.workspaces : merged.workspaces;
  last.current = { agents, workspaces };

  const labels = useMemo(() => new Map(hosts.map((host) => [host.hostId, host.label])), [hosts]);
  const values = [...states.values()];
  const phase = entries.length === 0 ? "ready" : fleetPhase(values);
  const error =
    [...states]
      .filter(([, state]) => state.error)
      .map(([hostId, state]) => `${labels.get(hostId) ?? hostId}: ${state.error}`)
      .join(" · ") || null;
  const truncated = values.some((state) => state.truncated);
  const reload = useCallback(() => fleet.current?.reload(), []);

  const apis = useMemo(() => new Map(entries.map((entry) => [entry.hostId, entry.api])), [entries]);
  const hostOf = merged.hostOf;
  // Read through a ref: `apiFor` changes only when a connection does, not on every agent update,
  // since whoever holds subscriptions through it starts them over when it changes.
  const hostOfRef = useRef(hostOf);
  hostOfRef.current = hostOf;
  const apiFor = useCallback(
    (agentId: string) => apis.get(hostOfRef.current.get(agentId) ?? "") ?? paseo,
    [apis, paseo],
  );

  return { agents, workspaces, phase, error, truncated, reload, hosts, hostOf, apiFor };
}

function sameEntries<Value>(before: ReadonlyMap<string, Value> | undefined, after: ReadonlyMap<string, Value>): boolean {
  if (!before || before.size !== after.size) return false;
  for (const [key, value] of after) if (before.get(key) !== value) return false;
  return true;
}
