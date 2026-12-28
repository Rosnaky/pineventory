import { useEffect, useRef } from "react";
import type { Item } from "../api/client";
import type { GuildData } from "../sync/state";
import type { GuildStore } from "../sync/store";
import { CheckoutForm, Holders } from "./CheckoutControls";

const WIDTH = 290;

interface Props {
  item: Item;
  data: GuildData;
  guildStore: GuildStore;
  me: string;
  /** Opened to return something, rather than to check out */
  returning: boolean;
  /** The grid cell it belongs to, in window coordinates */
  anchor: { x: number; y: number; height: number };
  onDetails(): void;
  onClose(): void;
}

/** Check out or return an item without leaving the grid. */
export function CheckoutPopup({ item, data, guildStore, me, returning, anchor, onDetails, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const checkouts = [...data.checkouts.values()]
    .filter(({ item_id }) => item_id === item.id)
    .sort((a, b) => Number(b.user_id === me) - Number(a.user_id === me));

  useEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
    // Enter should do what the clicked cell said
    dialog.querySelector<HTMLElement>(returning ? ".holders button" : "[name=quantity]")?.focus();
  }, []);

  // The browser's own close event arrives late, when the popup may already be open again.
  // So tell the grid right away, and ignore that event once this popup is gone.
  const close = () => {
    if (!ref.current) return;
    ref.current.close();
    onClose();
  };

  // Open upwards from cells in the lower half of the window
  const below = anchor.y < window.innerHeight / 2;
  const left = Math.max(8, Math.min(anchor.x, window.innerWidth - WIDTH - 8));
  const space = below ? window.innerHeight - anchor.y - anchor.height : anchor.y;
  return (
    <dialog
      ref={ref}
      className="popup"
      aria-label={item.item_name}
      style={{
        width: WIDTH,
        left,
        maxHeight: space - 12,
        ...(below ? { top: anchor.y + anchor.height + 4 } : { bottom: window.innerHeight - anchor.y + 4 }),
      }}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClose={close}
      // The content covers the dialog itself, so this is a click outside
      onClick={(event) => event.target === event.currentTarget && close()}
    >
      <div className="content">
        <header>
          <strong>{item.item_name}</strong>
          <button className="link muted" onClick={onDetails}>
            Details
          </button>
        </header>
        {item.quantity_available > 0 ? (
          <CheckoutForm item={item} guildStore={guildStore} onDone={close} />
        ) : (
          <span className="muted">None available</span>
        )}
        {checkouts.length > 0 && (
          <Holders
            checkouts={checkouts}
            data={data}
            guildStore={guildStore}
            onDone={close}
          />
        )}
      </div>
    </dialog>
  );
}
