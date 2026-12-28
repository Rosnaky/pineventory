import { describe, expect, it } from "vitest";
import { makeItem } from "../sync/testing";
import { COLUMNS, parseInput } from "./columns";
import { arrange, completeDraft, keepOrder } from "./rows";

const column = (id: string) => COLUMNS.find((c) => c.id === id)!;
const view = { search: "", subteam: "", sort: null };

describe("parseInput", () => {
  it.each([
    ["quantity_total", "1,200", { value: 1200 }],
    ["quantity_total", "0", { value: 0 }],
    ["quantity_total", "-1", { error: "Total must be a whole number" }],
    ["quantity_total", "2.5", { error: "Total must be a whole number" }],
    ["quantity_total", "lots", { error: "Total must be a whole number" }],
    ["subteam", "Embedded Flight Software", { value: "embedded flight software" }],
    ["subteam", "Marketing", { error: '"Marketing" isn\'t a subteam' }],
    ["item_name", "  Motor ", { value: "Motor" }],
    ["item_name", "  ", { error: "Item can't be empty" }],
    ["location", "x".repeat(101), { error: "Location can be up to 100 characters" }],
    ["description", "", { value: "" }],
  ])("%s: %s", (id, text, expected) => {
    expect(parseInput(column(id), text)).toEqual(expected);
  });
});

describe("arrange", () => {
  const items = [
    makeItem({ id: 1, item_name: "Bolt 10", quantity_total: 9 }),
    makeItem({ id: 2, item_name: "bolt 9", quantity_total: 100, subteam: "autonomy" }),
    makeItem({ id: 3, item_name: "Antenna", location: "Bay 4" }),
  ];
  it("sorts naturally", () => {
    expect(arrange(items, { ...view, sort: { column: "item_name", descending: false } }, {})).toEqual([3, 2, 1]);
    expect(arrange(items, { ...view, sort: { column: "quantity_total", descending: true } }, {})).toEqual([2, 3, 1]);
  });
  it("searches every column", () => {
    expect(arrange(items, { ...view, search: "bay antenna" }, {})).toEqual([3]);
    expect(arrange(items, { ...view, search: "bolt", subteam: "autonomy" }, {})).toEqual([2]);
  });
});

it("keepOrder holds rows still and adds only new items", () => {
  const known = new Set([1, 2, 3, 4]);
  // 4 was filtered out before, so an edit doesn't pull it in; 5 is new
  expect(keepOrder([3, 1, 2], [1, 3, 4, 5], (id) => id !== 2, known)).toEqual([3, 1, 5]);
});

it("completeDraft waits for every required cell", () => {
  const values = {
    item_name: "Motor",
    quantity_total: 3,
    location: "Lab",
    subteam: "mechanical",
    point_of_contact: "7",
  };
  expect(completeDraft({ key: 0, saving: false, values })).toBeNull();
  expect(completeDraft({ key: 0, saving: false, values: { ...values, purchase_order: "PO" } })).toEqual({
    item_name: "Motor",
    quantity: 3,
    location: "Lab",
    subteam: "mechanical",
    point_of_contact: "7",
    purchase_order: "PO",
  });
});
