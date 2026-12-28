import type { Presence, User } from "../api/client";

const COLORS = ["#c2410c", "#7c3aed", "#0369a1", "#be185d", "#4d7c0f", "#b45309", "#0f766e", "#4338ca"];

/** The same person gets the same color on everyone's screen. */
export function colorFor(userId: string): string {
  return COLORS[Number(BigInt(userId) % BigInt(COLORS.length))]!;
}

export function People({ presence, me }: { presence: ReadonlyMap<string, Presence>; me: string }) {
  // Someone with two tabs open is still one person.
  const users = new Map<string, User>([...presence.values()].map(({ user }) => [user.id, user]));
  users.delete(me);
  const people = [...users.values()];
  return (
    <div className="people" aria-label="Others here now">
      {people.slice(0, 5).map((user) => (
        <span key={user.id} className="avatar" title={user.username} style={{ background: colorFor(user.id) }}>
          {user.avatar_url ? <img src={user.avatar_url} alt={user.username} /> : user.username.charAt(0).toUpperCase()}
        </span>
      ))}
      {people.length > 5 && <span className="avatar more">+{people.length - 5}</span>}
    </div>
  );
}
