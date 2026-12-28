import { useState } from "react";
import type { Checkout } from "../api/client";
import type { GuildData } from "../sync/state";
import type { GuildStore } from "../sync/store";
import { formatDate, isOverdue } from "./format";

interface Props {
  data: GuildData;
  guildStore: GuildStore;
  onOpenItem(id: number): void;
}

export function Checkouts({ data, guildStore, onOpenItem }: Props) {
  const checkouts = [...data.checkouts.values()].sort(
    (a, b) => Number(isOverdue(b)) - Number(isOverdue(a)) || b.checked_out_at.localeCompare(a.checked_out_at),
  );
  if (!checkouts.length) return <p className="empty">Nothing is checked out.</p>;

  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th>Item</th>
            <th>Who</th>
            <th className="number">Qty</th>
            <th>Since</th>
            <th>Due</th>
            <th className="wide">Notes</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {checkouts.map((checkout) => (
            <tr key={checkout.id}>
              <td>
                <button className="link" onClick={() => onOpenItem(checkout.item_id)}>
                  {data.items.get(checkout.item_id)?.item_name ?? "Unknown item"}
                </button>
              </td>
              <td>{data.users[checkout.user_id] ?? "Unknown"}</td>
              <td className="number">{checkout.quantity}</td>
              <td>{formatDate(checkout.checked_out_at)}</td>
              <td>
                <DueDate checkout={checkout} />
              </td>
              <td className="wide">{checkout.notes}</td>
              <td className="number">
                <ReturnButton checkout={checkout} guildStore={guildStore} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DueDate({ checkout }: { checkout: Checkout }) {
  if (!checkout.expected_return_date) return <span className="muted">None</span>;
  const date = formatDate(checkout.expected_return_date);
  return isOverdue(checkout) ? <span className="overdue">{date} (overdue)</span> : <>{date}</>;
}

interface ReturnProps {
  checkout: Checkout;
  guildStore: GuildStore;
  onDone?(): void;
}

export function ReturnButton({ checkout, guildStore, onDone }: ReturnProps) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        // When this works, the row disappears with the live update.
        if (await guildStore.returnCheckout(checkout.id)) onDone?.();
        else setBusy(false);
      }}
    >
      Return
    </button>
  );
}
