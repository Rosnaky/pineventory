import { createStore } from "zustand/vanilla";
import {
  ApiError,
  type CheckoutRequest,
  type GuildApi,
  type Item,
  type ItemChanges,
  type ItemCreate,
  type ServerMsg,
  type User,
} from "../api/client";
import { type ConnectionState, LiveSocket } from "./socket";
import {
  addPending,
  applyMessages,
  applySnapshot,
  clearPending,
  emptyData,
  type Field,
  type FieldValue,
  type GuildData,
  viewItem,
} from "./state";

const FLUSH_MS = 16;
const SNAPSHOT_RETRY_MS = 3000;
const BATCH_LIMIT = 1000;
const UNDO_LIMIT = 100;

export interface CellEdit {
  id: number;
  field: Field;
  value: FieldValue;
}
interface AppliedEdit extends CellEdit {
  before: FieldValue;
}

export interface GuildState {
  data: GuildData;
  connection: ConnectionState;
  loaded: boolean;
  members: readonly User[];
  canUndo: boolean;
  canRedo: boolean;
}

interface Options {
  api: GuildApi;
  socketUrl: string;
  notify(message: string): void;
  /** Replaceable in tests */
  createSocket?: (...args: ConstructorParameters<typeof LiveSocket>) => Pick<LiveSocket, "start" | "stop" | "send">;
}

/** Keeps one server's inventory in sync and applies this browser's edits. */
export function createGuildStore({ api, socketUrl, notify, createSocket }: Options) {
  const store = createStore<GuildState>(() => ({
    data: emptyData,
    connection: "connecting",
    loaded: false,
    members: [],
    canUndo: false,
    canRedo: false,
  }));
  const setData = (update: (data: GuildData) => GuildData) =>
    store.setState((state) => ({ data: update(state.data) }));

  let stopped = false;
  // While a snapshot loads, messages wait here and are applied on top of it.
  let syncing = false;
  let syncId = 0;
  let inbox: ServerMsg[] = [];
  let flushTimer: ReturnType<typeof setTimeout> | undefined;

  function flush() {
    flushTimer = undefined;
    if (syncing || !inbox.length) return;
    const messages = inbox;
    inbox = [];
    setData((data) => applyMessages(data, messages, performance.now()));
  }

  async function sync() {
    const id = ++syncId;
    syncing = true;
    try {
      const snapshot = await api.snapshot();
      if (id !== syncId || stopped) return;
      setData((data) => applySnapshot(data, snapshot));
      store.setState({ loaded: true, connection: "live" });
      syncing = false;
      flush();
      if (store.getState().data.audit) void loadAudit();
    } catch (error) {
      if (id !== syncId || stopped) return;
      if (!accessLost(error)) setTimeout(() => id === syncId && !stopped && sync(), SNAPSHOT_RETRY_MS);
    }
  }

  function accessLost(error: unknown): boolean {
    if (!(error instanceof ApiError) || (error.status !== 401 && error.status !== 403)) return false;
    store.setState({ connection: error.status === 401 ? "logged-out" : "forbidden" });
    socket.stop();
    return true;
  }

  function report(error: unknown) {
    if (!accessLost(error)) notify(error instanceof Error ? error.message : "Something went wrong");
  }

  const socket = (createSocket ?? ((...args) => new LiveSocket(...args)))(socketUrl, {
    // The socket is already open here, so nothing can be missed between it and the snapshot.
    onOpen: () => void sync(),
    onMessage(message) {
      if (message.type === "resync") return void sync();
      inbox.push(message);
      flushTimer ??= setTimeout(flush, FLUSH_MS);
    },
    onState(connection) {
      if (connection !== "connecting" || !store.getState().loaded) store.setState({ connection });
      if (connection === "offline") setData((data) => ({ ...data, presence: new Map() }));
    },
  });

  function receiveItems(items: readonly Item[]) {
    setData((data) =>
      applyMessages(data, items.map((item) => ({ type: "item", item, users: {} })), performance.now()),
    );
  }

  // ===== Writes =====

  // One at a time, so two quick edits to a cell can't arrive out of order.
  let writes: Promise<unknown> = Promise.resolve();
  function enqueue<T>(write: () => Promise<T>): Promise<T> {
    const result = writes.then(write);
    writes = result.catch(() => {});
    return result;
  }

  async function write(edits: readonly CellEdit[]): Promise<boolean> {
    const byItem = new Map<number, Record<string, FieldValue>>();
    for (const { id, field, value } of edits) {
      byItem.set(id, { ...byItem.get(id), [field]: value });
    }
    const updates = [...byItem].map(([id, changes]) => ({ id, changes: changes as ItemChanges }));
    if (updates.length > BATCH_LIMIT) {
      notify(`You can change up to ${BATCH_LIMIT} items at once`);
      return false;
    }

    setData((data) => addPending(data, updates));
    try {
      const saved = await enqueue(async () => {
        const [first] = updates;
        return updates.length === 1 && first
          ? [await api.updateItem(first.id, first.changes)]
          : api.batch({ create: [], update: updates });
      });
      receiveItems(saved);
      return true;
    } catch (error) {
      report(error);
      return false;
    } finally {
      setData((data) => clearPending(data, updates));
    }
  }

  let undoStack: AppliedEdit[][] = [];
  let redoStack: AppliedEdit[][] = [];
  const updateHistory = () =>
    store.setState({ canUndo: undoStack.length > 0, canRedo: redoStack.length > 0 });

  const currentValue = (id: number, field: Field): FieldValue | undefined => {
    const item = viewItem(store.getState().data, id);
    return item && (item[field] ?? "");
  };

  async function edit(edits: readonly CellEdit[]) {
    const applied = edits.flatMap((change): AppliedEdit[] => {
      const before = currentValue(change.id, change.field);
      return before === undefined || before === change.value ? [] : [{ ...change, before }];
    });
    if (!applied.length) return;
    undoStack = [...undoStack, applied].slice(-UNDO_LIMIT);
    redoStack = [];
    updateHistory();
    if (!(await write(applied))) {
      undoStack = undoStack.filter((entry) => entry !== applied);
      updateHistory();
    }
  }

  async function step(direction: "undo" | "redo") {
    const [from, to] = direction === "undo" ? [undoStack, redoStack] : [redoStack, undoStack];
    const entry = from.pop();
    if (!entry) return;
    updateHistory();

    const [expected, target] =
      direction === "undo" ? (["value", "before"] as const) : (["before", "value"] as const);
    // Leave cells alone if someone else has changed them since.
    const usable = entry.filter((e) => currentValue(e.id, e.field) === e[expected]);
    if (usable.length < entry.length) notify("Skipped cells that someone else changed");
    if (!usable.length) return;
    if (await write(usable.map((e) => ({ id: e.id, field: e.field, value: e[target] })))) {
      to.push(usable);
      updateHistory();
    }
  }

  // ===== Members =====

  function rememberMembers(found: readonly User[]) {
    const known = new Map(store.getState().members.map((member) => [member.id, member]));
    for (const member of found) known.set(member.id, member);
    store.setState({ members: [...known.values()].sort((a, b) => a.username.localeCompare(b.username)) });
    setData((data) => ({
      ...data,
      users: { ...data.users, ...Object.fromEntries(found.map((m) => [m.id, m.username])) },
    }));
  }

  async function searchMembers(query: string): Promise<void> {
    try {
      rememberMembers(await api.members(query));
    } catch (error) {
      report(error);
    }
  }

  /** Turns pasted text into a member's id. */
  async function findMember(name: string): Promise<string | undefined> {
    const wanted = name.trim().replace(/^@/, "").toLowerCase();
    const match = () => store.getState().members.find((m) => m.username.toLowerCase() === wanted)?.id;
    if (!match()) await searchMembers(wanted);
    return match();
  }

  async function loadAudit() {
    try {
      const page = await api.audit();
      setData((data) => ({ ...data, audit: page.entries, users: { ...data.users, ...page.users } }));
    } catch (error) {
      report(error);
    }
  }

  /** Runs a server action, reporting failures. Resolves to whether it worked. */
  async function attempt(action: () => Promise<unknown>): Promise<boolean> {
    try {
      await enqueue(action);
      return true;
    } catch (error) {
      report(error);
      return false;
    }
  }

  return {
    store,
    start() {
      socket.start();
      void searchMembers("");
    },
    stop() {
      stopped = true;
      clearTimeout(flushTimer);
      socket.stop();
    },
    edit,
    undo: () => step("undo"),
    redo: () => step("redo"),
    createItems: (items: ItemCreate[]) =>
      attempt(async () => {
        const [first] = items;
        receiveItems(
          items.length === 1 && first
            ? [await api.createItem(first)]
            : await api.batch({ create: items, update: [] }),
        );
      }),
    deleteItem: (id: number) =>
      attempt(async () => {
        await api.deleteItem(id);
        setData((data) => applyMessages(data, [{ type: "item_deleted", id }]));
      }),
    checkout: (body: CheckoutRequest) => attempt(() => api.checkout(body)),
    returnCheckout: (id: number) => attempt(() => api.returnCheckout(id)),
    searchMembers,
    findMember,
    loadAudit,
    moveCursor: (itemId: number | null, column: string | null) =>
      socket.send({ type: "cursor", item_id: itemId, column }),
  };
}
export type GuildStore = ReturnType<typeof createGuildStore>;
