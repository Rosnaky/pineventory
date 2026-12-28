import {
  CompactSelection,
  DataEditor,
  type DataEditorRef,
  type DrawCellCallback,
  type EditListItem,
  type GridCell,
  GridCellKind,
  type GridColumn,
  type GridSelection,
  type Item as Cell,
  type Rectangle,
  type ProvideEditorCallback,
  type TextCell,
} from "@glideapps/glide-data-grid";
import { type RefObject, useCallback, useImperativeHandle, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import type { Item, ItemCreate } from "../api/client";
import { CheckoutPopup } from "../components/CheckoutPopup";
import { colorFor } from "../components/People";
import { cellKey, type Field, type FieldValue, type GuildData, viewItem } from "../sync/state";
import type { CellEdit, GuildStore } from "../sync/store";
import { notify } from "../toasts";
import { useMediaQuery } from "../useMediaQuery";
import { capitalize, type Column, COLUMNS, displayValue, parseInput, SUBTEAMS } from "./columns";
import { earlyKeys } from "./earlyKeys";
import { pickEditor } from "./PickEditor";
import { completeDraft, type Draft, type View } from "./rows";
import { TextEditor } from "./TextEditor";
import { darkTheme, lightTheme } from "./theme";

interface Props {
  guildStore: GuildStore;
  me: string;
  data: GuildData;
  order: readonly number[];
  view: View;
  onView(view: View): void;
  onOpenItem(id: number): void;
  /** Lets the toolbar jump to the empty row */
  actions: RefObject<GridActions | null>;
}

export interface GridActions {
  addItem(): void;
}

/** Text for one cell, by grid row and column */
interface Input {
  row: number;
  col: number;
  text: string;
}

const noSelection: GridSelection = { columns: CompactSelection.empty(), rows: CompactSelection.empty() };
/** What clicking a count does, written next to the number */
const cellAction = ({ id }: Column, item: Item) =>
  id === "available" && item.quantity_available > 0
    ? "Check out"
    : id === "checked_out" && item.quantity_total > item.quantity_available
      ? "Return"
      : "";
const newDraft = (key: number): Draft => ({ key, values: {}, saving: false });

export function InventoryGrid({ guildStore, me, data, order, view, onView, onOpenItem, actions }: Props) {
  const dark = useMediaQuery("(prefers-color-scheme: dark)");
  const [widths, setWidths] = useState<Record<string, number>>({});
  const [popup, setPopup] = useState<{ key: number; id: number; returning: boolean; anchor: Rectangle } | null>(null);
  const [selection, setSelection] = useState(noSelection);
  // The last draft is always blank: it's the empty row at the bottom.
  const [drafts, setDrafts] = useState<readonly Draft[]>([newDraft(0)]);
  const draftsRef = useRef(drafts);
  const nextKey = useRef(1);
  const editorRef = useRef<DataEditorRef>(null);

  useImperativeHandle(actions, () => ({
    addItem() {
      earlyKeys.text = "";
      const row = order.length + drafts.length - 1;
      setSelection({ ...noSelection, current: { cell: [0, row], range: { x: 0, y: row, width: 1, height: 1 }, rangeStack: [] } });
      editorRef.current?.scrollTo(0, row);
      editorRef.current?.focus();
    },
  }));

  const changeDrafts = (next: Draft[]) => {
    const tail = next.at(-1);
    if (!tail || tail.saving || Object.keys(tail.values).length) next.push(newDraft(nextKey.current++));
    draftsRef.current = next;
    setDrafts(next);
  };

  const columns = useMemo(
    () =>
      COLUMNS.map((column): GridColumn => {
        const arrow = view.sort?.column === column.id ? (view.sort.descending ? " ↓" : " ↑") : "";
        return { id: column.id, title: column.title + arrow, width: widths[column.id] ?? column.width };
      }),
    [view.sort, widths],
  );

  const cursors = useMemo(() => {
    const rows = new Map(order.map((id, row) => [id, row]));
    return [...data.presence.values()].flatMap(({ user, item_id, column }) => {
      const row = item_id == null ? undefined : rows.get(item_id);
      const col = COLUMNS.findIndex(({ id }) => id === column);
      return row === undefined || col < 0 ? [] : [{ row, col, name: user.username, color: colorFor(user.id) }];
    });
  }, [data.presence, order]);

  const getCellContent = useCallback(
    ([col, row]: Cell): GridCell => {
      const column = COLUMNS[col]!;
      const base = {
        kind: GridCellKind.Text,
        // Not part of the grid's own cell type; provideEditor uses it to pick an editor
        columnKind: column.kind,
        allowOverlay: column.kind !== "readonly",
        readonly: column.kind === "readonly",
        contentAlign: column.kind === "number" || column.kind === "readonly" ? "right" : "left",
      } as const;

      const id = order[row];
      const item = id === undefined ? undefined : viewItem(data, id);
      if (item) {
        const text = displayValue(column, item, data.users);
        const field = column.id as Field;
        return {
          ...base,
          data: text,
          displayData: text,
          copyData: text,
          cursor: column.kind === "readonly" ? "pointer" : undefined,
          themeOverride:
            column.id === "available"
              ? { textDark: item.quantity_available ? (dark ? "#5bb98c" : "#2f7d5b") : dark ? "#e58a7b" : "#b3402e" }
              : column.kind === "readonly"
                ? { textDark: dark ? "#9aa6a1" : "#5f6b66" }
                : undefined,
          lastUpdated: data.flashes.get(cellKey(item.id, field)),
        };
      }

      const draft = drafts[row - order.length];
      const value = draft?.values[column.id as Field];
      const started = draft && Object.keys(draft.values).length > 0;
      const text =
        value === undefined
          ? ""
          : column.kind === "contact"
            ? (data.users[value] ?? "Unknown")
            : column.kind === "subteam"
              ? capitalize(String(value))
              : String(value);
      const hint = draft && !started && col === 0 ? "Add an item" : started && column.required ? "Required" : "";
      return {
        ...base,
        allowOverlay: base.allowOverlay && !draft?.saving,
        data: text,
        displayData: text || hint,
        copyData: text,
        themeOverride: text && !draft?.saving ? undefined : { textDark: dark ? "#6d7974" : "#8b9691" },
      };
    },
    [data, drafts, order, dark],
  );

  // ===== Editing =====

  /** Every kind of edit ends up here: typing, pasting, filling and clearing. */
  async function applyInputs(inputs: readonly Input[]) {
    // Rows can move while a contact is looked up, so settle what they refer to first.
    const targets = inputs.map(({ row }) => ({ id: order[row], draft: draftsRef.current[row - order.length]?.key }));
    const extraRows = new Map<number, number>();
    const edits: CellEdit[] = [];
    const draftValues = new Map<number, Partial<Record<Field, FieldValue>>>();
    let problem = "";

    for (const [i, { row, col, text }] of inputs.entries()) {
      const column = COLUMNS[col];
      if (!column || column.kind === "readonly") continue;
      const field = column.id as Field;
      const { id } = targets[i]!;

      let parsed = parseInput(column, text);
      if ("error" in parsed && id === undefined && !text.trim()) {
        parsed = { value: "" }; // Clearing a draft's cell is fine
      } else if ("value" in parsed && column.kind === "contact") {
        const known = data.users[text.trim()] ? text.trim() : await guildStore.findMember(text);
        parsed = known ? { value: known } : { error: `No one here is called "${text.trim()}"` };
      }
      if ("error" in parsed) {
        problem ||= parsed.error;
        continue;
      }

      if (id !== undefined) {
        edits.push({ id, field, value: parsed.value });
      } else {
        let key = targets[i]!.draft ?? extraRows.get(row);
        if (key === undefined) extraRows.set(row, (key = nextKey.current++));
        draftValues.set(key, { ...draftValues.get(key), [field]: parsed.value });
      }
    }

    if (problem) notify(problem);
    if (edits.length) void guildStore.edit(edits);
    if (draftValues.size) editDrafts(draftValues);
  }

  function editDrafts(changes: ReadonlyMap<number, Partial<Record<Field, FieldValue>>>) {
    const next = draftsRef.current.filter((draft) => draft.saving || Object.keys(draft.values).length || changes.has(draft.key));
    for (const key of changes.keys()) {
      if (!next.some((draft) => draft.key === key)) next.push(newDraft(key));
    }

    const ready: { key: number; item: ItemCreate }[] = [];
    const merged = next.map((draft) => {
      const change = changes.get(draft.key);
      if (!change) return draft;
      const values = Object.fromEntries(
        Object.entries({ ...draft.values, ...change }).filter(([, value]) => value !== ""),
      );
      const updated = { ...draft, values };
      const item = completeDraft(updated);
      if (item) ready.push({ key: draft.key, item });
      return { ...updated, saving: !!item };
    });
    changeDrafts(merged.filter((draft) => Object.keys(draft.values).length));

    if (ready.length) {
      const keys = new Set(ready.map(({ key }) => key));
      void guildStore.createItems(ready.map(({ item }) => item)).then((saved) =>
        changeDrafts(
          saved
            ? draftsRef.current.filter(({ key }) => !keys.has(key))
            : draftsRef.current.map((draft) => (keys.has(draft.key) ? { ...draft, saving: false } : draft)),
        ),
      );
    }
  }

  const onCellsEdited = (list: readonly EditListItem[]) => {
    void applyInputs(
      list.map(({ location: [col, row], value }) => ({ row, col, text: String((value as TextCell).data ?? "") })),
    );
    return true;
  };

  const onPaste = ([col, row]: Cell, values: readonly (readonly string[])[]) => {
    const range = selection.current?.range;
    const single = values.length === 1 && values[0]?.length === 1 ? values[0][0]! : null;
    if (single !== null && range && range.width * range.height > 1) {
      // One copied value fills the whole selection
      const inputs: Input[] = [];
      for (let r = range.y; r < range.y + range.height; r++) {
        for (let c = range.x; c < range.x + range.width; c++) inputs.push({ row: r, col: c, text: single });
      }
      void applyInputs(inputs);
    } else {
      void applyInputs(values.flatMap((line, r) => line.map((text, c) => ({ row: row + r, col: col + c, text }))));
    }
    return false;
  };

  const provideEditor: ProvideEditorCallback<GridCell> = useMemo(() => {
    const pickers = {
      subteam: pickEditor({ useOptions: () => SUBTEAMS.map((name) => ({ value: name, label: capitalize(name) })) }),
      contact: pickEditor({
        useOptions: () =>
          useStore(guildStore.store, (state) => state.members).map(({ id, username }) => ({
            value: id,
            label: username,
          })),
        onSearch: (query) => void guildStore.searchMembers(query),
      }),
    };
    return (cell) => {
      const kind = (cell as { columnKind?: Column["kind"] }).columnKind;
      if (kind !== "subteam" && kind !== "contact") return { editor: TextEditor as never };
      return { editor: pickers[kind] as never, disablePadding: true };
    };
  }, [guildStore]);

  // ===== Drawing =====

  const openPopup = ([col, row]: Cell) => {
    const id = order[row];
    const anchor = editorRef.current?.getBounds(col, row);
    const column = COLUMNS[col];
    if (column?.kind !== "readonly" || id === undefined || !anchor) return;
    setPopup({ key: nextKey.current++, id, returning: column.id === "checked_out", anchor });
  };
  const popupItem = popup && viewItem(data, popup.id);

  const drawCell: DrawCellCallback = useCallback(
    ({ ctx, rect, row, col }, drawContent) => {
      drawContent();
      const id = order[row];
      const item = id === undefined ? undefined : viewItem(data, id);
      const action = item && cellAction(COLUMNS[col]!, item);
      if (action) {
        ctx.save();
        ctx.font = "500 12px Inter, system-ui, sans-serif";
        ctx.fillStyle = dark ? "#5bb98c" : "#2f7d5b";
        ctx.textBaseline = "middle";
        ctx.fillText(action, rect.x + 10, rect.y + rect.height / 2 + 1);
        ctx.restore();
      }
      const cursor = cursors.find((c) => c.row === row && c.col === col);
      if (!cursor) return;
      ctx.save();
      ctx.strokeStyle = cursor.color;
      ctx.lineWidth = 2;
      ctx.strokeRect(rect.x + 1, rect.y + 1, rect.width - 2, rect.height - 2);
      ctx.font = "500 10px Inter, system-ui, sans-serif";
      const width = Math.min(ctx.measureText(cursor.name).width + 8, rect.width);
      ctx.fillStyle = cursor.color;
      // On the side away from the cell's text
      const kind = COLUMNS[col]?.kind;
      const left = kind === "number" || kind === "readonly" ? rect.x : rect.x + rect.width - width;
      ctx.fillRect(left, rect.y, width, 13);
      ctx.fillStyle = "#ffffff";
      ctx.textBaseline = "middle";
      ctx.fillText(cursor.name, left + 4, rect.y + 7, width - 8);
      ctx.restore();
    },
    [cursors, data, order, dark],
  );

  return (
    <div
      className="grid"
      // Letters typed where no editor opened must not end up in the next cell
      onMouseDownCapture={() => {
        earlyKeys.text = "";
      }}
      onKeyDownCapture={(event) => {
        if (!(event.ctrlKey || event.metaKey) || (event.target as HTMLElement).tagName === "INPUT") return;
        const key = event.key.toLowerCase();
        if (key !== "z" && key !== "y") return;
        event.preventDefault();
        void (key === "y" || event.shiftKey ? guildStore.redo() : guildStore.undo());
      }}
    >
      <DataEditor
        ref={editorRef}
        width="100%"
        height="100%"
        columns={columns}
        rows={order.length + drafts.length}
        getCellContent={getCellContent}
        getCellsForSelection
        onCellsEdited={onCellsEdited}
        onPaste={onPaste}
        fillHandle
        freezeColumns={1}
        rowMarkers="number"
        rowHeight={32}
        headerHeight={34}
        smoothScrollX
        smoothScrollY
        theme={dark ? darkTheme : lightTheme}
        provideEditor={provideEditor}
        gridSelection={selection}
        onGridSelectionChange={(next) => {
          setSelection(next);
          const cell = next.current?.cell;
          const id = cell && order[cell[1]];
          guildStore.moveCursor(id ?? null, id === undefined ? null : COLUMNS[cell![0]]!.id);
        }}
        onKeyDown={({ key, ctrlKey, metaKey }) => {
          const cell = selection.current?.cell;
          const typing = key.length === 1 && !ctrlKey && !metaKey && cell && getCellContent(cell).allowOverlay;
          earlyKeys.text = typing ? earlyKeys.text + key : "";
        }}
        onCellClicked={openPopup}
        onCellActivated={openPopup}
        onHeaderClicked={(col) => {
          const { id } = COLUMNS[col]!;
          const { sort } = view;
          // Ascending, then descending, then back to the original order
          onView({
            ...view,
            sort: sort?.column !== id ? { column: id, descending: false } : sort.descending ? null : { column: id, descending: true },
          });
        }}
        onColumnResize={(column, width) => setWidths((current) => ({ ...current, [column.id!]: width }))}
        drawCell={drawCell}
      />
      {popupItem && (
        <CheckoutPopup
          key={popup.key}
          item={popupItem}
          data={data}
          guildStore={guildStore}
          me={me}
          returning={popup.returning}
          anchor={popup.anchor}
          onDetails={() => {
            setPopup(null);
            onOpenItem(popupItem.id);
          }}
          onClose={() => {
            setPopup(null);
            editorRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}
