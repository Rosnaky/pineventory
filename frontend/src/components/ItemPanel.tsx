import { useRef } from "react";
import type { Item } from "../api/client";
import { capitalize } from "../grid/columns";
import type { GuildData } from "../sync/state";
import type { GuildStore } from "../sync/store";
import { CheckoutForm, Holders } from "./CheckoutControls";

interface Props {
  item: Item;
  data: GuildData;
  guildStore: GuildStore;
  onClose(): void;
}

export function ItemPanel({ item, data, guildStore, onClose }: Props) {
  const confirmRef = useRef<HTMLDialogElement>(null);
  const checkouts = [...data.checkouts.values()].filter(({ item_id }) => item_id === item.id);

  return (
    <aside className="panel" aria-label={item.item_name} onKeyDown={(event) => event.key === "Escape" && onClose()}>
      <header>
        <h2>{item.item_name}</h2>
        <button className="icon" aria-label="Close" onClick={onClose}>
          ✕
        </button>
      </header>

      <p className="available">
        <strong>{item.quantity_available}</strong> of {item.quantity_total} available
      </p>
      <dl>
        <dt>Location</dt>
        <dd>{item.location}</dd>
        <dt>Subteam</dt>
        <dd>{capitalize(item.subteam)}</dd>
        <dt>Contact</dt>
        <dd>{data.users[item.point_of_contact] ?? "Unknown"}</dd>
        <dt>Purchase order</dt>
        <dd>
          {item.purchase_order.startsWith("https://") ? (
            <a href={item.purchase_order} target="_blank" rel="noreferrer">
              Open link
            </a>
          ) : (
            item.purchase_order
          )}
        </dd>
        {item.description && (
          <>
            <dt>Description</dt>
            <dd>{item.description}</dd>
          </>
        )}
      </dl>

      {item.quantity_available > 0 && <CheckoutForm item={item} guildStore={guildStore} />}

      {checkouts.length > 0 && (
        <section>
          <h3>Checked out</h3>
          <Holders checkouts={checkouts} data={data} guildStore={guildStore} />
        </section>
      )}

      <footer>
        <button
          className="danger"
          disabled={checkouts.length > 0}
          title={checkouts.length ? "Return everything before deleting" : undefined}
          onClick={() => confirmRef.current?.showModal()}
        >
          Delete item
        </button>
      </footer>
      <dialog ref={confirmRef} onKeyDown={(event) => event.stopPropagation()}>
        <h2>Delete {item.item_name}?</h2>
        <p>This also deletes its checkout history. You can't undo it.</p>
        <form method="dialog">
          <button>Cancel</button>
          <button
            className="danger"
            onClick={async () => {
              if (await guildStore.deleteItem(item.id)) onClose();
            }}
          >
            Delete
          </button>
        </form>
      </dialog>
    </aside>
  );
}
