import type { Item, ItemCreate } from "../api/client";
import type { Field, FieldValue } from "../sync/state";
import { COLUMNS, displayValue } from "./columns";

export interface View {
  search: string;
  subteam: string;
  sort: { column: string; descending: boolean } | null;
}

/** Which items to show, and in what order. */
export function arrange(items: readonly Item[], view: View, users: Readonly<Record<string, string>>): number[] {
  const words = view.search.toLowerCase().split(/\s+/).filter(Boolean);
  const matching = items.filter((item) => {
    if (view.subteam && item.subteam !== view.subteam) return false;
    if (!words.length) return true;
    const text = COLUMNS.map((column) => displayValue(column, item, users)).join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });

  const column = COLUMNS.find(({ id }) => id === view.sort?.column);
  const direction = view.sort?.descending ? -1 : 1;
  const keyed = matching.map((item) => ({ id: item.id, key: column ? displayValue(column, item, users) : "" }));
  keyed.sort(
    (a, b) => direction * a.key.localeCompare(b.key, undefined, { numeric: true, sensitivity: "base" }) || a.id - b.id,
  );
  return keyed.map(({ id }) => id);
}

/**
 * Keeps rows where they are while items change, so a row never jumps away or
 * disappears as someone edits it. New items go to the end.
 */
export function keepOrder(previous: readonly number[], arranged: readonly number[], exists: (id: number) => boolean, known: ReadonlySet<number>): number[] {
  const shown = new Set(previous);
  return [
    ...previous.filter(exists),
    ...arranged.filter((id) => !shown.has(id) && !known.has(id)),
  ];
}

/** A new row that isn't saved until its required cells are filled. */
export interface Draft {
  key: number;
  values: Partial<Record<Field, FieldValue>>;
  saving: boolean;
}

export function completeDraft({ values }: Draft): ItemCreate | null {
  const missing = COLUMNS.some(({ id, required }) => required && values[id as Field] === undefined);
  if (missing || !values.quantity_total) return null;
  const { quantity_total, ...rest } = values;
  return { ...rest, quantity: quantity_total } as ItemCreate;
}
