import type { PaseoAgent, PaseoWorkspace } from "@getpaseo/client";
import { describe, expect, it } from "vitest";
import {
  createFleetCache,
  floorLine,
  floorTier,
  hostOfWorkspace,
  localWorkspaceId,
  mergeHosts,
  planFloors,
  qualify,
  type HostInfo,
} from "../client/hosts-model";
import { buildForest, countStates, groupByWorkspace } from "../client/model";
import { floorsInView } from "../client/scene-model";
import { layoutOffice } from "../client/office-model";

function agent(id: string, overrides: Partial<PaseoAgent> = {}): PaseoAgent {
  return {
    id,
    provider: "claude",
    cwd: "/repo",
    workspaceId: "ws-a",
    model: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    status: "idle",
    pendingPermissions: [],
    labels: {},
    title: id,
    ...overrides,
  } as unknown as PaseoAgent;
}

function workspace(id: string, name: string): PaseoWorkspace {
  return { id, name, projectDisplayName: "proj" } as unknown as PaseoWorkspace;
}

const host = (hostId: string, label: string, status: HostInfo["status"] = "online"): HostInfo => ({ hostId, label, status });

describe("workspace ids across hosts", () => {
  it("qualifies an id with its host and reads both back", () => {
    const id = qualify("srv-1", "ws-a");
    expect(hostOfWorkspace(id)).toBe("srv-1");
    expect(localWorkspaceId(id)).toBe("ws-a");
    expect(hostOfWorkspace("ws-a")).toBeNull();
    expect(localWorkspaceId("ws-a")).toBe("ws-a");
  });

  it("gives agents without a workspace one room per host, not one shared room", () => {
    expect(qualify("srv-1", null)).not.toBe(qualify("srv-2", null));
    expect(localWorkspaceId(qualify("srv-1", null))).toBe("");
  });
});

describe("mergeHosts", () => {
  it("keeps the same workspace id on two hosts apart", () => {
    const fleet = mergeHosts([
      { hostId: "h1", agents: new Map([["a1", agent("a1")]]), workspaces: new Map([["ws-a", workspace("ws-a", "One")]]) },
      { hostId: "h2", agents: new Map([["a2", agent("a2")]]), workspaces: new Map([["ws-a", workspace("ws-a", "Two")]]) },
    ]);
    expect(fleet.agents.get("a1")?.workspaceId).toBe(qualify("h1", "ws-a"));
    expect(fleet.agents.get("a2")?.workspaceId).toBe(qualify("h2", "ws-a"));
    expect(fleet.workspaces.get(qualify("h1", "ws-a"))?.name).toBe("One");
    expect(fleet.workspaces.get(qualify("h2", "ws-a"))?.name).toBe("Two");
    expect(fleet.hostOf.get("a2")).toBe("h2");
    const groups = groupByWorkspace(buildForest(fleet.agents.values(), null), fleet.workspaces);
    expect(groups.map((group) => group.name).sort()).toEqual(["proj · One", "proj · Two"]);
  });

  it("keeps an agent reported by two hosts once, from the first", () => {
    const fleet = mergeHosts([
      { hostId: "h1", agents: new Map([["a1", agent("a1")]]), workspaces: new Map() },
      { hostId: "h2", agents: new Map([["a1", agent("a1")]]), workspaces: new Map() },
    ]);
    expect(fleet.agents.size).toBe(1);
    expect(fleet.hostOf.get("a1")).toBe("h1");
  });

  it("hands back the same copy for an agent object that did not change", () => {
    const cache = createFleetCache();
    const a1 = agent("a1");
    const first = mergeHosts([{ hostId: "h1", agents: new Map([["a1", a1]]), workspaces: new Map() }], cache);
    const second = mergeHosts(
      [{ hostId: "h1", agents: new Map([["a1", a1], ["a2", agent("a2")]]), workspaces: new Map() }],
      cache,
    );
    expect(second.agents.get("a1")).toBe(first.agents.get("a1"));
  });

  it("names a room it has no workspace for by the daemon's own id", () => {
    const fleet = mergeHosts([
      { hostId: "h1", agents: new Map([["a1", agent("a1", { workspaceId: "abcdefghij" })], ["a2", agent("a2", { workspaceId: null as unknown as string })]]), workspaces: new Map() },
    ]);
    const names = groupByWorkspace(buildForest(fleet.agents.values(), null), fleet.workspaces).map((group) => group.name);
    expect(names.sort()).toEqual(["No workspace", "abcdefgh"]);
  });
});

describe("planFloors", () => {
  const hosts = [
    host("h-idle", "alpha"),
    host("h-ask", "zeta"),
    host("h-work", "beta"),
    host("h-quiet", "gamma"),
    host("h-off", "delta", "offline"),
  ];
  const agents = [
    agent("i1", { workspaceId: qualify("h-idle", "w") }),
    agent("q1", { workspaceId: qualify("h-ask", "w"), pendingPermissions: [{ id: "p" }] as never }),
    agent("w1", { workspaceId: qualify("h-work", "w"), status: "running" }),
    agent("c1", { workspaceId: qualify("h-quiet", "w"), status: "closed" }),
  ];
  const hostOf = new Map(agents.map((entry) => [entry.id, hostOfWorkspace(entry.workspaceId!)!]));
  const roots = buildForest(agents, null);
  const all = groupByWorkspace(roots, new Map());
  // As the view does: rooms nobody is in are left out.
  const shown = all.filter((group) => group.counts.closed !== group.roots.length);

  it("puts the floors that need you first, then failed, working, anyone in", () => {
    const plan = planFloors(hosts, roots, shown, hostOf);
    expect(plan.floors.map((floor) => floor.label)).toEqual(["zeta", "beta", "alpha"]);
    expect(plan.floors[0]?.groups.map((group) => group.workspaceId)).toEqual([qualify("h-ask", "w")]);
  });

  it("folds a host nobody is in, and lists one that is not connected apart", () => {
    const plan = planFloors(hosts, roots, shown, hostOf);
    expect(plan.quiet.map((floor) => floor.label)).toEqual(["gamma"]);
    expect(plan.quiet[0]?.counts.closed).toBe(1);
    expect(plan.away.map((entry) => entry.label)).toEqual(["delta"]);
  });

  it("shows a quiet host's floor once it is opened, or a filter brought its rooms back", () => {
    expect(planFloors(hosts, roots, shown, hostOf, new Set(["h-quiet"])).floors.map((floor) => floor.label)).toContain("gamma");
    expect(planFloors(hosts, roots, all, hostOf).floors.map((floor) => floor.label)).toContain("gamma");
  });

  it("orders floors within a tier by name, so a new agent does not reorder them", () => {
    expect(floorTier(countStates([]))).toBe(4);
    const twoWorking = [host("b", "bravo"), host("a", "alpha")];
    const busy = [
      agent("x", { workspaceId: qualify("b", "w"), status: "running" }),
      agent("y", { workspaceId: qualify("a", "w"), status: "running" }),
      agent("z", { workspaceId: qualify("a", "w"), status: "running" }),
    ];
    const forest = buildForest(busy, null);
    const owners = new Map(busy.map((entry) => [entry.id, hostOfWorkspace(entry.workspaceId!)!]));
    const plan = planFloors(twoWorking, forest, groupByWorkspace(forest, new Map()), owners);
    expect(plan.floors.map((floor) => floor.label)).toEqual(["alpha", "bravo"]);
  });

  it("describes a floor by who is in and the most pressing thing", () => {
    const plan = planFloors(hosts, roots, shown, hostOf);
    expect(plan.floors.map(floorLine)).toEqual(["1 in · 1 need you", "1 in · 1 working", "1 in"]);
  });
});

describe("floorsInView", () => {
  const office = layoutOffice(
    groupByWorkspace(buildForest([agent("a", { workspaceId: "w1" })], null), new Map()),
    { width: 20 },
  );
  const tile = 10;
  const height = office.height * tile;

  it("reports the rooms of the floors on screen only", () => {
    const floors = [
      { office, top: 0 },
      { office: { ...office, rooms: office.rooms.map((room) => ({ ...room, workspaceId: "w2" })) }, top: height + 40 },
    ];
    expect(floorsInView(floors, 0, height, tile)).toEqual(["w1"]);
    expect(floorsInView(floors, height + 40, height, tile)).toEqual(["w2"]);
    expect(floorsInView(floors, height / 2, height + 40, tile)).toEqual(["w1", "w2"]);
  });
});
