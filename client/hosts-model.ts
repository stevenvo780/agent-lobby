import type { PaseoAgent, PaseoWorkspace } from "./paseo-types";
import { hostOfWorkspace, qualify } from "./host-ids";
import { STATE_ORDER, countStates, type CrewGroup, type CrewNode, type CrewState } from "./model";

export { hostOfWorkspace, localWorkspaceId, qualify } from "./host-ids";

export type HostStatus = "idle" | "connecting" | "online" | "offline" | "error";

export interface HostInfo {
  hostId: string;
  label: string;
  status: HostStatus;
}

/** What one host's directory holds, as `createDirectoryController` reported it. */
export interface HostDirectory {
  hostId: string;
  agents: ReadonlyMap<string, PaseoAgent>;
  workspaces: ReadonlyMap<string, PaseoWorkspace>;
}

export interface Fleet {
  /** Every host's agents, with their `workspaceId` qualified by their host. */
  agents: ReadonlyMap<string, PaseoAgent>;
  /** Every host's workspaces, keyed by qualified ID. */
  workspaces: ReadonlyMap<string, PaseoWorkspace>;
  /** agentId → the host it lives on. */
  hostOf: ReadonlyMap<string, string>;
}

/**
 * The qualified copies already made, by the object they were made from. A
 * directory keeps the same object for an agent that did not change, so the
 * merged view does too, and nothing downstream draws it again.
 */
export interface FleetCache {
  agents: WeakMap<PaseoAgent, PaseoAgent>;
  workspaces: WeakMap<PaseoWorkspace, PaseoWorkspace>;
}

export function createFleetCache(): FleetCache {
  return { agents: new WeakMap(), workspaces: new WeakMap() };
}

/**
 * One directory out of every host's. An agent ID reported by two hosts (the
 * same daemon configured twice) is kept once, from the first host listed.
 */
export function mergeHosts(hosts: readonly HostDirectory[], cache: FleetCache = createFleetCache()): Fleet {
  const agents = new Map<string, PaseoAgent>();
  const workspaces = new Map<string, PaseoWorkspace>();
  const hostOf = new Map<string, string>();
  for (const host of hosts) {
    for (const [id, agent] of host.agents) {
      if (hostOf.has(id)) continue;
      let copy = cache.agents.get(agent);
      if (!copy) {
        copy = { ...agent, workspaceId: qualify(host.hostId, agent.workspaceId) };
        cache.agents.set(agent, copy);
      }
      agents.set(id, copy);
      hostOf.set(id, host.hostId);
    }
    for (const [id, workspace] of host.workspaces) {
      let copy = cache.workspaces.get(workspace);
      if (!copy) {
        copy = { ...workspace, id: qualify(host.hostId, id) };
        cache.workspaces.set(workspace, copy);
      }
      workspaces.set(copy.id, copy);
    }
  }
  return { agents, workspaces, hostOf };
}

/** One host's part of the office: its title, and the rooms of its workspaces. */
export interface Floor extends HostInfo {
  /** Every agent of the host, closed ones too. */
  counts: Record<CrewState, number>;
  /** Agents that are not closed. */
  live: number;
  /** The rooms to draw, as the view filtered them. */
  groups: CrewGroup[];
}

export interface FloorPlan {
  /** Hosts with somebody in, or opened by hand, busiest first. */
  floors: Floor[];
  /** Online hosts nobody is in: listed by name, folded away. */
  quiet: Floor[];
  /** Hosts not connected right now. */
  away: HostInfo[];
}

function liveCount(counts: Record<CrewState, number>): number {
  return STATE_ORDER.reduce((sum, state) => (state === "closed" ? sum : sum + counts[state]), 0);
}

/**
 * Coarse tiers, so that a floor moves only when what it needs from you
 * changes, not on every agent that starts: needs you, failed, working, anyone
 * in, nobody in. Within a tier, by name.
 */
export function floorTier(counts: Record<CrewState, number>): number {
  if (counts["needs-input"] > 0) return 0;
  if (counts.failed > 0) return 1;
  if (counts.working > 0) return 2;
  return liveCount(counts) > 0 ? 3 : 4;
}

/**
 * Puts each host's rooms on its own floor. `roots` is every agent's tree,
 * for the counts; `groups` are the rooms the view chose to show. A host with
 * nobody in is folded into `quiet` unless it is in `opened`; a host that is
 * not online goes to `away` whatever it last held.
 */
export function planFloors(
  hosts: readonly HostInfo[],
  roots: readonly CrewNode[],
  groups: readonly CrewGroup[],
  hostOf: ReadonlyMap<string, string>,
  opened: ReadonlySet<string> = new Set(),
): FloorPlan {
  const rootsOf = new Map<string, CrewNode[]>();
  for (const root of roots) {
    const hostId = hostOf.get(root.agent.id);
    if (hostId === undefined) continue;
    const list = rootsOf.get(hostId) ?? [];
    list.push(root);
    rootsOf.set(hostId, list);
  }
  const groupsOf = new Map<string, CrewGroup[]>();
  for (const group of groups) {
    const hostId = hostOfWorkspace(group.workspaceId);
    if (hostId === null) continue;
    const list = groupsOf.get(hostId) ?? [];
    list.push(group);
    groupsOf.set(hostId, list);
  }
  const floors: Floor[] = [];
  const quiet: Floor[] = [];
  const away: HostInfo[] = [];
  for (const host of hosts) {
    if (host.status !== "online") {
      away.push({ hostId: host.hostId, label: host.label, status: host.status });
      continue;
    }
    const counts = countStates(rootsOf.get(host.hostId) ?? []);
    const floor: Floor = {
      ...host,
      counts,
      live: liveCount(counts),
      groups: groupsOf.get(host.hostId) ?? [],
    };
    // A floor nobody is in still shows when a search or filter brought its rooms back, or it was opened.
    if (floor.live === 0 && floor.groups.length === 0 && !opened.has(host.hostId)) quiet.push(floor);
    else floors.push(floor);
  }
  const byTier = (a: Floor, b: Floor) =>
    floorTier(a.counts) - floorTier(b.counts) || a.label.localeCompare(b.label) || a.hostId.localeCompare(b.hostId);
  floors.sort(byTier);
  quiet.sort(byTier);
  away.sort((a, b) => a.label.localeCompare(b.label));
  return { floors, quiet, away };
}

/** "5 in · 2 need you": who is in, and the most pressing of what they are doing. */
export function floorLine(floor: Pick<Floor, "counts" | "live">): string {
  const { counts } = floor;
  const pressing =
    counts["needs-input"] > 0
      ? `${counts["needs-input"]} need you`
      : counts.failed > 0
        ? `${counts.failed} failed`
        : counts.working > 0
          ? `${counts.working} working`
          : null;
  return pressing ? `${floor.live} in · ${pressing}` : `${floor.live} in`;
}
