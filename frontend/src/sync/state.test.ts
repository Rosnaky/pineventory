import { describe, expect, it } from "vitest";
import type { Item, ServerMsg } from "../api/client";
import { addPending, applyMessages, applySnapshot, clearPending, emptyData, viewItem } from "./state";
import { makeCheckout, makeItem } from "./testing";

const itemMsg = (item: Item): ServerMsg => ({ type: "item", item, users: {} });
const withItem = (item: Item) => applySnapshot(emptyData, { items: [item], checkouts: [], users: {} });

describe("applyMessages", () => {
  it("ignores versions it already has or has passed", () => {
    const data = withItem(makeItem({ version: 5, location: "Bay" }));
    const next = applyMessages(data, [itemMsg(makeItem({ version: 4, location: "Old" })), itemMsg(makeItem({ version: 5, location: "Same" }))]);
    expect(next.items.get(1)!.location).toBe("Bay");
  });

  it("never brings back a deleted item", () => {
    const next = applyMessages(withItem(makeItem()), [{ type: "item_deleted", id: 1 }, itemMsg(makeItem({ version: 9 }))]);
    expect(next.items.size).toBe(0);
  });

  it("flashes only cells changed by someone else", () => {
    let data = withItem(makeItem({ version: 1 }));
    data = addPending(data, [{ id: 1, changes: { location: "Mine" } }]);
    data = applyMessages(data, [itemMsg(makeItem({ version: 2, location: "Mine", item_name: "Theirs" }))], 42);
    expect([...data.flashes]).toEqual([["1:item_name", 42]]);
  });

  it("removes returned checkouts for good", () => {
    const open = makeCheckout({ version: 1 });
    const next = applyMessages(emptyData, [
      { type: "checkout", checkout: open, users: {} },
      { type: "checkout", checkout: { ...open, version: 2, returned_at: "2030-01-01T00:00:00Z" }, users: {} },
      { type: "checkout", checkout: open, users: {} },
    ]);
    expect(next.checkouts.size).toBe(0);
  });
});

describe("pending edits", () => {
  it("merges with changes others make to different cells", () => {
    let data = addPending(withItem(makeItem()), [{ id: 1, changes: { location: "Mine" } }]);
    data = applyMessages(data, [itemMsg(makeItem({ version: 2, item_name: "Theirs" }))]);
    expect(viewItem(data, 1)).toMatchObject({ location: "Mine", item_name: "Theirs" });
  });

  it("recalculates what's available when the total changes", () => {
    const data = addPending(withItem(makeItem({ quantity_total: 10, quantity_available: 7 })), [{ id: 1, changes: { quantity_total: 5 } }]);
    expect(viewItem(data, 1)!.quantity_available).toBe(2);
  });

  it("keeps a newer edit to the same cell when an older one finishes", () => {
    let data = addPending(withItem(makeItem()), [{ id: 1, changes: { location: "First" } }]);
    data = addPending(data, [{ id: 1, changes: { location: "Second" } }]);
    data = clearPending(data, [{ id: 1, changes: { location: "First" } }]);
    expect(viewItem(data, 1)!.location).toBe("Second");
    data = clearPending(data, [{ id: 1, changes: { location: "Second" } }]);
    expect(data.pending.size).toBe(0);
  });
});
