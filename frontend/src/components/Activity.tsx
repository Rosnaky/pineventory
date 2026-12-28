import { useEffect } from "react";
import type { GuildData } from "../sync/state";
import type { GuildStore } from "../sync/store";
import { formatTime } from "./format";

export function Activity({ data, guildStore }: { data: GuildData; guildStore: GuildStore }) {
  useEffect(() => {
    void guildStore.loadAudit();
  }, [guildStore]);

  if (!data.audit) return <p className="empty">Loading activity…</p>;
  if (!data.audit.length) return <p className="empty">No activity yet.</p>;
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th>When</th>
            <th>Who</th>
            <th>Item</th>
            <th className="wide">What</th>
          </tr>
        </thead>
        <tbody>
          {data.audit.map((entry) => (
            <tr key={entry.id}>
              <td className="muted">{formatTime(entry.created_at)}</td>
              <td>{data.users[entry.user_id] ?? "Unknown"}</td>
              <td>{entry.item_id ? data.items.get(entry.item_id)?.item_name : ""}</td>
              <td className="wide">{entry.details}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
