import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { guildApi, type Guild, logout, type Me } from "../api/client";
import { capitalize, SUBTEAMS } from "../grid/columns";
import { type GridActions, InventoryGrid } from "../grid/InventoryGrid";
import { arrange, keepOrder, type View } from "../grid/rows";
import { viewItem } from "../sync/state";
import { createGuildStore, type GuildStore } from "../sync/store";
import { notify } from "../toasts";
import { useMediaQuery } from "../useMediaQuery";
import { Activity } from "./Activity";
import { Checkouts } from "./Checkouts";
import { ItemCards } from "./ItemCards";
import { ItemPanel } from "./ItemPanel";
import { People } from "./People";

const TABS = ["Inventory", "Checkouts", "Activity"] as const;

interface Props {
  me: Me;
  guild: Guild;
  onOpenGuild(guild: Guild): void;
  onLoggedOut(): void;
}

export function Workspace(props: Props) {
  const [guildStore, setGuildStore] = useState<GuildStore | null>(null);
  const guildId = props.guild.id;

  useEffect(() => {
    const store = createGuildStore({
      api: guildApi(guildId),
      socketUrl: `${location.origin.replace(/^http/, "ws")}/ws/${guildId}`,
      notify,
    });
    store.start();
    setGuildStore(store);
    return () => store.stop();
  }, [guildId]);

  return guildStore && <Loaded {...props} guildStore={guildStore} />;
}

function Loaded({ me, guild, onOpenGuild, onLoggedOut, guildStore }: Props & { guildStore: GuildStore }) {
  const { data, connection, loaded } = useStore(guildStore.store);
  const [tab, setTab] = useState<(typeof TABS)[number]>("Inventory");
  const [view, setView] = useState<View>({ search: "", subteam: "", sort: null });
  const [openItem, setOpenItem] = useState<number | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const gridActions = useRef<GridActions>(null);
  const narrow = useMediaQuery("(max-width: 720px)");

  useEffect(() => {
    if (connection === "logged-out") onLoggedOut();
  }, [connection, onLoggedOut]);

  useEffect(() => {
    document.title = `${guild.name} · Pineventory`;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "f" && searchRef.current) {
        event.preventDefault();
        searchRef.current.select();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [guild.name]);

  const items = useMemo(
    () => [...data.items.keys()].map((id) => viewItem(data, id)!),
    [data.items, data.pending],
  );

  // Re-sort when the view changes, not when an item does.
  const last = useRef<{ view: View; loaded: boolean; order: number[]; known: Set<number> } | null>(null);
  const order = useMemo(() => {
    const arranged = arrange(items, view, data.users);
    const previous = last.current;
    const next =
      previous && previous.view === view && previous.loaded === loaded
        ? keepOrder(previous.order, arranged, (id) => data.items.has(id), previous.known)
        : arranged;
    last.current = { view, loaded, order: next, known: new Set(data.items.keys()) };
    return next;
  }, [items, view, loaded]);

  const selected = openItem === null ? undefined : viewItem(data, openItem);

  if (connection === "forbidden") {
    return (
      <main className="message">
        <h1>You no longer have access to {guild.name}</h1>
        <a href="/">Go to your servers</a>
      </main>
    );
  }

  return (
    <div className="workspace">
      <header className="topbar">
        <img src="/icon.svg" alt="" width={24} height={24} />
        {me.guilds.length > 1 ? (
          <select
            className="guild"
            aria-label="Server"
            value={guild.id}
            onChange={(event) => onOpenGuild(me.guilds.find(({ id }) => id === event.target.value)!)}
          >
            {me.guilds.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        ) : (
          <strong className="guild">{guild.name}</strong>
        )}
        <nav>
          {TABS.map((name) => (
            <button key={name} aria-current={tab === name ? "page" : undefined} onClick={() => setTab(name)}>
              {name}
              {name === "Checkouts" && data.checkouts.size > 0 && (
                <span className="count">{data.checkouts.size}</span>
              )}
            </button>
          ))}
        </nav>
        <div className="spacer" />
        <Status connection={connection} loaded={loaded} />
        <People presence={data.presence} me={me.user.id} />
        <details className="menu">
          <summary aria-label="Account">{me.user.username}</summary>
          <div>
            {guild.sheet_url?.startsWith("https://") && (
              <a href={guild.sheet_url} target="_blank" rel="noreferrer">
                Google Sheet copy
              </a>
            )}
            <button onClick={() => logout().then(onLoggedOut, (error: Error) => notify(error.message))}>
              Log out
            </button>
          </div>
        </details>
      </header>

      {tab === "Inventory" && (
        <div className="filters">
          <input
            ref={searchRef}
            type="search"
            placeholder="Search inventory"
            aria-label="Search inventory"
            value={view.search}
            onChange={(event) => setView({ ...view, search: event.target.value })}
          />
          <select
            aria-label="Subteam"
            value={view.subteam}
            onChange={(event) => setView({ ...view, subteam: event.target.value })}
          >
            <option value="">All subteams</option>
            {SUBTEAMS.map((name) => (
              <option key={name} value={name}>
                {capitalize(name)}
              </option>
            ))}
          </select>
          <span className="muted">{loaded && `${order.length} ${order.length === 1 ? "item" : "items"}`}</span>
          <div className="spacer" />
          {!narrow && loaded && (
            <button className="primary" onClick={() => gridActions.current?.addItem()}>
              Add item
            </button>
          )}
        </div>
      )}

      <div className="body">
        <main>
          {!loaded ? (
            <p className="empty">Loading inventory…</p>
          ) : tab === "Checkouts" ? (
            <Checkouts data={data} guildStore={guildStore} onOpenItem={setOpenItem} />
          ) : tab === "Activity" ? (
            <Activity data={data} guildStore={guildStore} />
          ) : narrow ? (
            <ItemCards data={data} order={order} onOpenItem={setOpenItem} />
          ) : (
            <InventoryGrid
              guildStore={guildStore}
              me={me.user.id}
              data={data}
              order={order}
              view={view}
              onView={setView}
              onOpenItem={setOpenItem}
              actions={gridActions}
            />
          )}
        </main>
        {selected && (
          <ItemPanel
            key={selected.id}
            item={selected}
            data={data}
            guildStore={guildStore}
            onClose={() => setOpenItem(null)}
          />
        )}
      </div>
    </div>
  );
}

function Status({ connection, loaded }: { connection: string; loaded: boolean }) {
  const offline = loaded && connection === "offline";
  return (
    <span className={`status ${offline ? "offline" : ""}`} role="status">
      {offline ? "Reconnecting…" : ""}
    </span>
  );
}
