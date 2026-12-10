import type { PaseoAgent, PaseoWorkspace } from "./paseo-types";
import {
  createDirectoryController,
  type DirectoryApi,
  type DirectoryController,
  type DirectoryOptions,
} from "./directory-controller";
import type { WorkspaceFeed } from "./workspace-feed";

/** One host the fleet follows: its ID and the API of its current connection. */
export interface FleetEntry<Api extends DirectoryApi = DirectoryApi> {
  hostId: string;
  api: Api;
}

export interface HostState {
  agents: ReadonlyMap<string, PaseoAgent>;
  workspaces: ReadonlyMap<string, PaseoWorkspace>;
  phase: "loading" | "ready" | "error";
  error: string | null;
  truncated: boolean;
}

export interface FleetDirectory<Api extends DirectoryApi = DirectoryApi> {
  /**
   * Follows exactly these hosts: a host new here, or on a new connection, is
   * loaded and followed; one no longer here is let go of and forgotten.
   */
  sync(entries: readonly FleetEntry<Api>[]): void;
  /** Loads every host again. */
  reload(): void;
  /** Lets go of every host; nothing is reported after. */
  stop(): void;
}

const EMPTY_HOST: HostState = {
  agents: new Map(),
  workspaces: new Map(),
  phase: "loading",
  error: null,
  truncated: false,
};

/**
 * One `createDirectoryController` per host, each on its own connection, so
 * each host carries the same one agent and one workspace list subscription a
 * single-host view does. `report` gets every host's state after each change.
 */
export function createFleetDirectory<Api extends DirectoryApi>(
  feedFor: (api: Api) => WorkspaceFeed,
  report: (states: ReadonlyMap<string, HostState>) => void,
  options: DirectoryOptions = {},
): FleetDirectory<Api> {
  const running = new Map<string, { api: Api; controller: DirectoryController }>();
  let states: ReadonlyMap<string, HostState> = new Map();
  let alive = true;

  const update = (hostId: string, patch: Partial<HostState>) => {
    // A host let go of since then reports nothing.
    if (!alive || !running.has(hostId)) return;
    const before = states.get(hostId) ?? EMPTY_HOST;
    // The backstop reports the same truncation and no error every few minutes: nothing to draw.
    const keys = Object.keys(patch) as (keyof HostState)[];
    if (states.has(hostId) && keys.every((key) => patch[key] === before[key])) return;
    const next = new Map(states);
    next.set(hostId, { ...before, ...patch });
    states = next;
    report(states);
  };

  const forget = (hostId: string) => {
    running.get(hostId)?.controller.stop();
    running.delete(hostId);
    if (!states.has(hostId)) return;
    const next = new Map(states);
    next.delete(hostId);
    states = next;
    if (alive) report(states);
  };

  return {
    sync(entries) {
      if (!alive) return;
      const wanted = new Map(entries.map((entry) => [entry.hostId, entry.api]));
      for (const [hostId, current] of [...running]) {
        if (wanted.get(hostId) !== current.api) forget(hostId);
      }
      for (const [hostId, api] of wanted) {
        if (running.has(hostId)) continue;
        const controller = createDirectoryController(
          api,
          feedFor(api),
          {
            agents: (agents) => update(hostId, { agents }),
            workspaces: (workspaces) => update(hostId, { workspaces }),
            phase: (phase) => update(hostId, { phase }),
            error: (error) => update(hostId, { error }),
            truncated: (truncated) => update(hostId, { truncated }),
          },
          options,
        );
        running.set(hostId, { api, controller });
        controller.start();
      }
    },
    reload() {
      for (const { controller } of running.values()) controller.reload();
    },
    stop() {
      if (!alive) return;
      alive = false;
      for (const { controller } of running.values()) controller.stop();
      running.clear();
    },
  };
}

/** The view's phase across hosts: ready once any host is, loading while any still loads. */
export function fleetPhase(states: Iterable<HostState>): "loading" | "ready" | "error" {
  let loading = false;
  let any = false;
  for (const state of states) {
    any = true;
    if (state.phase === "ready") return "ready";
    if (state.phase === "loading") loading = true;
  }
  return !any || loading ? "loading" : "error";
}
