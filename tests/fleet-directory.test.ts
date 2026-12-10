import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentUpdate, DirectoryApi } from "../client/directory-controller";
import { createFleetDirectory, fleetPhase, type HostState } from "../client/fleet-directory";
import { createWorkspaceFeed, type WorkspaceFeed, type WorkspaceFeedApi } from "../client/workspace-feed";
import { agent, fakeDaemon, workspace } from "./fake-daemon";

type Api = DirectoryApi & WorkspaceFeedApi;
const settle = () => vi.advanceTimersByTimeAsync(0);

function daemonWith(agentId: string) {
  const daemon = fakeDaemon();
  daemon.agents.set(agentId, agent(agentId));
  daemon.workspaces.set("ws-a", workspace("ws-a", agentId));
  return daemon;
}

function setup() {
  const feeds = new WeakMap<object, WorkspaceFeed>();
  const feedFor = (api: Api) => {
    let feed = feeds.get(api);
    if (!feed) feeds.set(api, (feed = createWorkspaceFeed(api, 10_000)));
    return feed;
  };
  let states: ReadonlyMap<string, HostState> = new Map();
  const fleet = createFleetDirectory<Api>(feedFor, (next) => (states = next), { backstopMs: 10_000 });
  return { fleet, states: () => states };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("fleet directory", () => {
  it("follows each host on its own connection, one agent and one workspace subscription each", async () => {
    const one = daemonWith("a1");
    const two = daemonWith("a2");
    const { fleet, states } = setup();
    fleet.sync([
      { hostId: "h1", api: one.api },
      { hostId: "h2", api: two.api },
    ]);
    await settle();
    expect([...states().get("h1")!.agents.keys()]).toEqual(["a1"]);
    expect([...states().get("h2")!.agents.keys()]).toEqual(["a2"]);
    for (const daemon of [one, two]) {
      expect(daemon.agentFeeds.size).toBe(1);
      expect(daemon.workspaceFeeds.size).toBe(1);
    }
    expect(fleetPhase(states().values())).toBe("ready");
  });

  it("applies a host's live updates to that host only", async () => {
    const one = daemonWith("a1");
    const two = daemonWith("a2");
    const { fleet, states } = setup();
    fleet.sync([
      { hostId: "h1", api: one.api },
      { hostId: "h2", api: two.api },
    ]);
    await settle();
    two.emitAgent({ kind: "upsert", agent: agent("a3") } as unknown as AgentUpdate);
    expect([...states().get("h2")!.agents.keys()].sort()).toEqual(["a2", "a3"]);
    expect([...states().get("h1")!.agents.keys()]).toEqual(["a1"]);
  });

  it("lets go of a host that left, and starts over on a new connection", async () => {
    const one = daemonWith("a1");
    const two = daemonWith("a2");
    const { fleet, states } = setup();
    fleet.sync([
      { hostId: "h1", api: one.api },
      { hostId: "h2", api: two.api },
    ]);
    await settle();
    fleet.sync([{ hostId: "h1", api: one.api }]);
    await settle();
    expect(states().has("h2")).toBe(false);
    expect(two.agentFeeds.size).toBe(0);
    expect(two.workspaceFeeds.size).toBe(0);
    // The same host, reconnected: the old connection is released and the new one loaded.
    const again = daemonWith("a1b");
    fleet.sync([{ hostId: "h1", api: again.api }]);
    await settle();
    expect(one.agentFeeds.size).toBe(0);
    expect(again.agentFeeds.size).toBe(1);
    expect([...states().get("h1")!.agents.keys()]).toEqual(["a1b"]);
  });

  it("keeps a host it already follows as it is when synced again", async () => {
    const one = daemonWith("a1");
    const { fleet } = setup();
    fleet.sync([{ hostId: "h1", api: one.api }]);
    await settle();
    const lists = one.log.length;
    fleet.sync([{ hostId: "h1", api: one.api }]);
    await settle();
    expect(one.log.length).toBe(lists);
  });

  it("holds nothing and reports nothing once stopped", async () => {
    const one = daemonWith("a1");
    const { fleet, states } = setup();
    fleet.sync([{ hostId: "h1", api: one.api }]);
    await settle();
    fleet.stop();
    const before = states();
    one.emitAgent({ kind: "upsert", agent: agent("late") } as unknown as AgentUpdate);
    await settle();
    expect(states()).toBe(before);
    expect(one.agentFeeds.size).toBe(0);
    expect(one.workspaceFeeds.size).toBe(0);
  });

  it("reads loading while every host still loads, and error only when every host failed", () => {
    const state = (phase: HostState["phase"]): HostState => ({
      agents: new Map(),
      workspaces: new Map(),
      phase,
      error: null,
      truncated: false,
    });
    expect(fleetPhase([state("loading"), state("error")])).toBe("loading");
    expect(fleetPhase([state("error"), state("ready")])).toBe("ready");
    expect(fleetPhase([state("error"), state("error")])).toBe("error");
  });
});
