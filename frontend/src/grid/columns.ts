import type { Item, Subteam } from "../api/client";
import type { Field, FieldValue } from "../sync/state";

/**
 * The inventory grid's columns, in order. To add one, add it here, to the
 * models in app/db/models.py, and to a new database migration.
 */
export interface Column {
  id: Field | "available" | "checked_out";
  title: string;
  width: number;
  kind: "text" | "number" | "subteam" | "contact" | "readonly";
  required?: boolean;
  maxLength?: number;
}

export const COLUMNS: readonly Column[] = [
  { id: "item_name", title: "Item", width: 240, kind: "text", required: true, maxLength: 200 },
  { id: "available", title: "Available", width: 130, kind: "readonly" },
  { id: "quantity_total", title: "Total", width: 80, kind: "number", required: true },
  { id: "checked_out", title: "Out", width: 100, kind: "readonly" },
  { id: "location", title: "Location", width: 150, kind: "text", required: true, maxLength: 100 },
  { id: "subteam", title: "Subteam", width: 190, kind: "subteam", required: true },
  { id: "point_of_contact", title: "Contact", width: 140, kind: "contact", required: true },
  { id: "purchase_order", title: "Purchase order", width: 180, kind: "text", required: true },
  { id: "description", title: "Description", width: 320, kind: "text", maxLength: 1000 },
];

export const SUBTEAMS: readonly Subteam[] = [
  "mechanical",
  "electrical",
  "embedded flight software",
  "autonomy",
  "operations",
];

export const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** What a column shows for an item. */
export function displayValue(column: Column, item: Item, users: Readonly<Record<string, string>>): string {
  switch (column.id) {
    case "available":
      return String(item.quantity_available);
    case "checked_out":
      return String(item.quantity_total - item.quantity_available);
    case "subteam":
      return capitalize(item.subteam);
    case "point_of_contact":
      return users[item.point_of_contact] ?? "Unknown";
    default:
      return String(item[column.id] ?? "");
  }
}

export type Parsed = { value: FieldValue } | { error: string };

/** Checks typed or pasted text. Contacts are looked up separately, since that needs the server. */
export function parseInput(column: Column, text: string): Parsed {
  const trimmed = text.trim();
  if (!trimmed) {
    return column.required ? { error: `${column.title} can't be empty` } : { value: "" };
  }
  if (column.kind === "number") {
    const number = Number(trimmed.replace(/,/g, ""));
    if (!Number.isInteger(number) || number < 0 || number > 2_147_483_647) {
      return { error: `${column.title} must be a whole number` };
    }
    return { value: number };
  }
  if (column.kind === "subteam") {
    const subteam = SUBTEAMS.find((name) => name === trimmed.toLowerCase());
    return subteam ? { value: subteam } : { error: `"${trimmed}" isn't a subteam` };
  }
  if (column.maxLength && trimmed.length > column.maxLength) {
    return { error: `${column.title} can be up to ${column.maxLength} characters` };
  }
  return { value: trimmed };
}
