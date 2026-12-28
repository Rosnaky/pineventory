import type { Checkout, Item } from "../api/client";

export const makeItem = (overrides: Partial<Item> = {}): Item => ({
  id: 1,
  item_name: "Motor",
  quantity_total: 10,
  quantity_available: 10,
  location: "Lab",
  subteam: "mechanical",
  point_of_contact: "900000000000000001",
  purchase_order: "PO 1",
  description: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  version: 1,
  ...overrides,
});

export const makeCheckout = (overrides: Partial<Checkout> = {}): Checkout => ({
  id: 1,
  item_id: 1,
  user_id: "900000000000000001",
  quantity: 1,
  checked_out_at: "2026-01-01T00:00:00Z",
  expected_return_date: null,
  returned_at: null,
  notes: null,
  version: 1,
  ...overrides,
});
