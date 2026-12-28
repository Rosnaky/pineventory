import { useState } from "react";
import { capitalize } from "../grid/columns";
import { type GuildData, viewItem } from "../sync/state";

const PAGE = 100;

/** The inventory on phones, where a grid is awkward to use. */
export function ItemCards({ data, order, onOpenItem }: { data: GuildData; order: number[]; onOpenItem(id: number): void }) {
  const [limit, setLimit] = useState(PAGE);
  if (!order.length) return <p className="empty">No items found.</p>;
  return (
    <ul className="cards">
      {order.slice(0, limit).map((id) => {
        const item = viewItem(data, id);
        return (
          item && (
            <li key={id}>
              <button onClick={() => onOpenItem(id)}>
                <span>
                  <strong>{item.item_name}</strong>
                  <span className="muted">
                    {item.location} · {capitalize(item.subteam)}
                  </span>
                </span>
                <span className={item.quantity_available ? "" : "muted"}>
                  {item.quantity_available} of {item.quantity_total}
                </span>
              </button>
            </li>
          )
        );
      })}
      {order.length > limit && (
        <li>
          <button className="more" onClick={() => setLimit(limit + PAGE)}>
            Show more
          </button>
        </li>
      )}
    </ul>
  );
}
