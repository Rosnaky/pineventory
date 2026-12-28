import type { AuditEntry, Checkout, Item, ItemChanges, Presence, ServerMsg, Snapshot } from "../api/client";

export type Field = keyof ItemChanges;
export type FieldValue = string | number;

const AUDIT_LIMIT = 500;

/** Everything known about one server. Treated as immutable. */
export interface GuildData {
  /** Items as last confirmed by the server */
  items: ReadonlyMap<number, Item>;
  /** This browser's unconfirmed edits, layered over `items` */
  pending: ReadonlyMap<number, ItemChanges>;
  checkouts: ReadonlyMap<number, Checkout>;
  users: Readonly<Record<string, string>>;
  presence: ReadonlyMap<string, Presence>;
  /** Newest first; null until loaded */
  audit: readonly AuditEntry[] | null;
  /** When a cell was last changed by someone else, keyed by cellKey */
  flashes: ReadonlyMap<string, number>;
  /** Rows that are gone for good, so late messages can't bring them back */
  deletedItems: ReadonlySet<number>;
  closedCheckouts: ReadonlySet<number>;
}

export const emptyData: GuildData = {
  items: new Map(),
  pending: new Map(),
  checkouts: new Map(),
  users: {},
  presence: new Map(),
  audit: null,
  flashes: new Map(),
  deletedItems: new Set(),
  closedCheckouts: new Set(),
};

const FIELDS: readonly Field[] = [
  "item_name",
  "quantity_total",
  "location",
  "subteam",
  "point_of_contact",
  "purchase_order",
  "description",
];

export const cellKey = (id: number, field: Field) => `${id}:${field}`;

/** An item with this browser's unconfirmed edits applied. */
export function viewItem(data: GuildData, id: number): Item | undefined {
  const item = data.items.get(id);
  const changes = data.pending.get(id);
  if (!item || !changes) return item;
  const checkedOut = item.quantity_total - item.quantity_available;
  const total = changes.quantity_total ?? item.quantity_total;
  return { ...item, ...changes, quantity_available: Math.max(0, total - checkedOut) };
}

export function applySnapshot(data: GuildData, snapshot: Snapshot): GuildData {
  return {
    ...data,
    items: new Map(snapshot.items.map((item) => [item.id, item])),
    checkouts: new Map(snapshot.checkouts.map((checkout) => [checkout.id, checkout])),
    users: { ...data.users, ...snapshot.users },
  };
}

/** Applies messages in order. Anything older than what we hold is ignored. */
export function applyMessages(data: GuildData, messages: readonly ServerMsg[], now = 0): GuildData {
  const items = new Map(data.items);
  const checkouts = new Map(data.checkouts);
  const presence = new Map(data.presence);
  const flashes = new Map(data.flashes);
  const deletedItems = new Set(data.deletedItems);
  const closedCheckouts = new Set(data.closedCheckouts);
  let users = data.users;
  let audit = data.audit;

  for (const message of messages) {
    if ("users" in message) users = { ...users, ...message.users };

    switch (message.type) {
      case "item": {
        const next = message.item;
        const current = items.get(next.id);
        if (deletedItems.has(next.id) || (current && current.version >= next.version)) break;
        if (current) {
          const seen = { ...current, ...data.pending.get(next.id) };
          for (const field of FIELDS) {
            if (seen[field] !== next[field]) flashes.set(cellKey(next.id, field), now);
          }
        }
        items.set(next.id, next);
        break;
      }
      case "item_deleted":
        items.delete(message.id);
        deletedItems.add(message.id);
        break;
      case "checkout": {
        const next = message.checkout;
        const current = checkouts.get(next.id);
        if (closedCheckouts.has(next.id) || (current && current.version >= next.version)) break;
        if (next.returned_at) {
          checkouts.delete(next.id);
          closedCheckouts.add(next.id);
        } else {
          checkouts.set(next.id, next);
        }
        break;
      }
      case "checkout_deleted":
        checkouts.delete(message.id);
        closedCheckouts.add(message.id);
        break;
      case "audit":
        if (audit && !audit.some((entry) => entry.id === message.entry.id)) {
          audit = [message.entry, ...audit].slice(0, AUDIT_LIMIT);
        }
        break;
      case "welcome":
        presence.clear();
        for (const person of message.presence) presence.set(person.id, person);
        break;
      case "presence":
        presence.set(message.presence.id, message.presence);
        break;
      case "left":
        presence.delete(message.id);
        break;
    }
  }
  return {
    ...data,
    items,
    checkouts,
    presence,
    flashes,
    deletedItems,
    closedCheckouts,
    users,
    audit,
  };
}

export function addPending(data: GuildData, edits: readonly { id: number; changes: ItemChanges }[]): GuildData {
  const pending = new Map(data.pending);
  for (const { id, changes } of edits) pending.set(id, { ...pending.get(id), ...changes });
  return { ...data, pending };
}

/** Drops confirmed or rejected edits, unless the cell has been edited again since. */
export function clearPending(data: GuildData, edits: readonly { id: number; changes: ItemChanges }[]): GuildData {
  const pending = new Map(data.pending);
  for (const { id, changes } of edits) {
    const left: Record<string, FieldValue | undefined> = { ...pending.get(id) };
    for (const [field, value] of Object.entries(changes)) {
      if (left[field] === value) delete left[field];
    }
    if (Object.keys(left).length) pending.set(id, left as ItemChanges);
    else pending.delete(id);
  }
  return { ...data, pending };
}
