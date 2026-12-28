import { type FormEvent, useRef, useState } from "react";
import type { Checkout, Item } from "../api/client";
import type { GuildData } from "../sync/state";
import type { GuildStore } from "../sync/store";
import { DueDate, ReturnButton } from "./Checkouts";
import { formatDate } from "./format";

interface FormProps {
  item: Item;
  guildStore: GuildStore;
  onDone?(): void;
}

export function CheckoutForm({ item, guildStore, onDone }: FormProps) {
  const [busy, setBusy] = useState(false);
  const quantityRef = useRef<HTMLInputElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const due = values.get("due") as string;
    setBusy(true);
    const ok = await guildStore.checkout({
      item_id: item.id,
      quantity: Number(values.get("quantity")),
      // Due at the end of the chosen day, in this person's timezone
      expected_return_date: due ? new Date(`${due}T23:59:59`).toISOString() : null,
      notes: (values.get("notes") as string).trim() || null,
    });
    setBusy(false);
    if (!ok) return;
    form.reset();
    onDone?.();
  }

  const today = new Date().toLocaleDateString("en-CA");
  return (
    <form className="checkout" onSubmit={submit}>
      <div className="quick">
        <div className="stepper">
          <button type="button" aria-label="Fewer" onClick={() => quantityRef.current?.stepDown()}>
            −
          </button>
          <input
            ref={quantityRef}
            name="quantity"
            type="number"
            aria-label="Quantity"
            min={1}
            max={item.quantity_available}
            defaultValue={1}
            required
          />
          <button type="button" aria-label="More" onClick={() => quantityRef.current?.stepUp()}>
            +
          </button>
        </div>
        <button className="primary" disabled={busy}>
          Check out
        </button>
      </div>
      <details>
        <summary>Add a return date or note</summary>
        <div className="fields">
          <label>
            Return by
            <input name="due" type="date" min={today} />
          </label>
          <label>
            Note
            <input name="notes" maxLength={500} />
          </label>
        </div>
      </details>
    </form>
  );
}

interface HoldersProps {
  checkouts: readonly Checkout[];
  data: GuildData;
  guildStore: GuildStore;
  onDone?(): void;
}

/** Who has an item, each with a button to return it. */
export function Holders({ checkouts, data, guildStore, onDone }: HoldersProps) {
  return (
    <ul className="holders">
      {checkouts.map((checkout) => (
        <li key={checkout.id}>
          <div>
            <strong>{data.users[checkout.user_id] ?? "Unknown"}</strong> has {checkout.quantity}
            <div className="muted">
              Since {formatDate(checkout.checked_out_at)}
              {checkout.expected_return_date && (
                <>
                  , due <DueDate checkout={checkout} />
                </>
              )}
            </div>
            {checkout.notes && <div className="muted">{checkout.notes}</div>}
          </div>
          <ReturnButton checkout={checkout} guildStore={guildStore} onDone={onDone} />
        </li>
      ))}
    </ul>
  );
}
