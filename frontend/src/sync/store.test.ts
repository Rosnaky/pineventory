import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type GuildApi, type Item, type ServerMsg, type Snapshot } from "../api/client";
import { viewItem } from "./state";
import { createGuildStore } from "./store";
import { makeItem } from "./testing";

function setup(items: Item[] = [makeItem()]) {
  let server = new Map(items.map((item) => [item.id, item]));
  const update = (id: number, changes: object) => {
    const item = { ...server.get(id)!, ...changes, version: server.get(id)!.version + 1 };
    server.set(id, item);
    return item;
  };
  const api = {
    snapshot: vi.fn(async (): Promise<Snapshot> => ({ items: [...server.values()], checkouts: [], users: {} })),
    members: vi.fn(async () => [{ id: "7", username: "Dana", avatar_url: null }]),
    updateItem: vi.fn(async (id: number, changes: object) => update(id, changes)),
    batch: vi.fn(async ({ update: updates = [] }: { update?: { id: number; changes: object }[] }) =>
      updates.map(({ id, changes }) => update(id, changes)),
    ),
  };
  const notify = vi.fn();
  let handlers!: { onOpen(): void; onMessage(message: ServerMsg): void; onState(state: never): void };
  const guild = createGuildStore({
    api: api as unknown as GuildApi,
    socketUrl: "",
    notify,
    createSocket: (_url, given) => {
      handlers = given;
      return { start() {}, stop() {}, send() {} };
    },
  });
  const location = (id = 1) => viewItem(guild.store.getState().data, id)?.location;
  return { api, guild, notify, update, location, open: () => handlers.onOpen(), message: (m: ServerMsg) => handlers.onMessage(m), setServer: (s: Item[]) => (server = new Map(s.map((i) => [i.id, i]))) };
}

const settle = () => vi.advanceTimersByTimeAsync(50);
const edit = (value: string, id = 1) => ({ id, field: "location" as const, value });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("syncing", () => {
  it("applies messages that arrive while the snapshot loads on top of it", async () => {
    const t = setup();
    let finish!: (snapshot: Snapshot) => void;
    t.api.snapshot.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    t.open();
    t.message({ type: "item", item: makeItem({ version: 3, location: "Newer" }), users: {} });
    t.message({ type: "item_deleted", id: 2 });
    await settle();
    expect(t.guild.store.getState().loaded).toBe(false);

    finish({ items: [makeItem({ version: 2 }), makeItem({ id: 2 })], checkouts: [], users: {} });
    await settle();
    expect(t.location()).toBe("Newer");
    expect(t.location(2)).toBeUndefined();
  });

  it("catches up after reconnecting", async () => {
    const t = setup();
    t.open();
    await settle();
    t.setServer([makeItem({ version: 8, location: "Moved" }), makeItem({ id: 3 })]);
    t.open();
    await settle();
    expect(t.location()).toBe("Moved");
    expect(t.location(3)).toBe("Lab");
  });

  it("retries a failed snapshot", async () => {
    const t = setup();
    t.api.snapshot.mockRejectedValueOnce(new ApiError(503, "down"));
    t.open();
    await vi.advanceTimersByTimeAsync(4000);
    expect(t.guild.store.getState().loaded).toBe(true);
  });
});

describe("editing", () => {
  it("shows an edit at once and keeps it when saved", async () => {
    const t = setup();
    t.open();
    await settle();
    void t.guild.edit([edit("Bay")]);
    expect(t.location()).toBe("Bay");
    await settle();
    expect(t.location()).toBe("Bay");
    expect(t.guild.store.getState().data.pending.size).toBe(0);
  });

  it("rolls back and explains a rejected edit", async () => {
    const t = setup();
    t.open();
    await settle();
    t.api.updateItem.mockRejectedValueOnce(new ApiError(409, "Nope"));
    await t.guild.edit([edit("Bay")]);
    expect(t.location()).toBe("Lab");
    expect(t.notify).toHaveBeenCalledWith("Nope");
    expect(t.guild.store.getState().canUndo).toBe(false);
  });

  it("sends quick edits in order", async () => {
    const t = setup();
    t.open();
    await settle();
    const sent: string[] = [];
    t.api.updateItem.mockImplementation(async (id, changes) => {
      await new Promise((resolve) => setTimeout(resolve, sent.length ? 1 : 30));
      sent.push((changes as { location: string }).location);
      return t.update(id, changes);
    });
    void t.guild.edit([edit("A")]);
    void t.guild.edit([edit("B")]);
    await vi.advanceTimersByTimeAsync(100);
    expect(sent).toEqual(["A", "B"]);
    expect(t.location()).toBe("B");
  });

  it("stops when access is lost", async () => {
    const t = setup();
    t.open();
    await settle();
    t.api.updateItem.mockRejectedValueOnce(new ApiError(401, "Log in"));
    await t.guild.edit([edit("Bay")]);
    expect(t.guild.store.getState().connection).toBe("logged-out");
  });
});

describe("undo", () => {
  it("undoes and redoes a multi-item edit as one step", async () => {
    const t = setup([makeItem(), makeItem({ id: 2 })]);
    t.open();
    await settle();
    await t.guild.edit([edit("Bay", 1), edit("Bay", 2)]);
    await t.guild.undo();
    expect([t.location(1), t.location(2)]).toEqual(["Lab", "Lab"]);
    await t.guild.redo();
    expect([t.location(1), t.location(2)]).toEqual(["Bay", "Bay"]);
    expect(t.api.batch).toHaveBeenCalledTimes(3);
  });

  it("leaves cells that someone else changed since", async () => {
    const t = setup();
    t.open();
    await settle();
    await t.guild.edit([edit("Mine")]);
    t.message({ type: "item", item: t.update(1, { location: "Theirs" }), users: {} });
    await settle();
    await t.guild.undo();
    expect(t.location()).toBe("Theirs");
  });
});

it("finds members by pasted name", async () => {
  const t = setup();
  expect(await t.guild.findMember(" @dana ")).toBe("7");
  expect(await t.guild.findMember("nobody")).toBeUndefined();
});
