import { useEffect, useState } from "react";
import { ApiError, getMe, type Guild, type Me } from "./api/client";
import { Toasts } from "./components/Toasts";
import { Workspace } from "./components/Workspace";

const LAST_GUILD = "pineventory:guild";

const guildFromUrl = () => /^\/g\/(\d+)$/.exec(location.pathname)?.[1];

export function App() {
  const [me, setMe] = useState<Me | "logged-out" | "error" | null>(null);
  const [guildId, setGuildId] = useState(guildFromUrl);

  useEffect(() => {
    getMe().then(setMe, (error) =>
      setMe(error instanceof ApiError && error.status === 401 ? "logged-out" : "error"),
    );
    const onNavigate = () => setGuildId(guildFromUrl());
    window.addEventListener("popstate", onNavigate);
    return () => window.removeEventListener("popstate", onNavigate);
  }, []);

  if (!me) return null;
  if (me === "logged-out") return <Login />;
  if (me === "error") {
    return (
      <Message title="Can't reach Pineventory">
        <button className="primary" onClick={() => location.reload()}>
          Try again
        </button>
      </Message>
    );
  }

  const wanted = guildId ?? localStorage.getItem(LAST_GUILD);
  const guild = me.guilds.find(({ id }) => id === wanted) ?? (guildId ? undefined : me.guilds[0]);
  if (!guild) {
    return (
      <Message title={guildId ? "You don't have access to this server" : "No servers yet"}>
        <p>
          {guildId
            ? "Ask someone on the team to invite you on Discord."
            : "Pineventory shows Discord servers that you and the bot are both in."}
        </p>
        {guildId && me.guilds.length > 0 && <a href="/">Go to your servers</a>}
      </Message>
    );
  }

  const open = (next: Guild) => {
    history.pushState(null, "", `/g/${next.id}`);
    setGuildId(next.id);
  };
  localStorage.setItem(LAST_GUILD, guild.id);
  return (
    <>
      <Workspace key={guild.id} me={me} guild={guild} onOpenGuild={open} onLoggedOut={() => setMe("logged-out")} />
      <Toasts />
    </>
  );
}

function Login() {
  const failed = new URLSearchParams(location.search).get("login") === "failed";
  const next = guildFromUrl() ? `?next=${location.pathname}` : "";
  return (
    <Message title="Pineventory">
      <p>Your team's inventory, live.</p>
      {failed && <p className="error">Login didn't work. Please try again.</p>}
      <a className="button primary" href={`/auth/login${next}`}>
        Log in with Discord
      </a>
    </Message>
  );
}

function Message({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="message">
      <img src="/icon.svg" alt="" width={48} height={48} />
      <h1>{title}</h1>
      {children}
    </main>
  );
}
