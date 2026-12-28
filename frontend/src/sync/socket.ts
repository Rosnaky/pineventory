import type { ClientMsg, ServerMsg } from "../api/client";

export type ConnectionState = "connecting" | "live" | "offline" | "logged-out" | "forbidden";

const PING_EVERY_MS = 25_000;
const PONG_WITHIN_MS = 10_000;
const MAX_BACKOFF_MS = 15_000;

interface Handlers {
  onOpen(): void;
  onMessage(message: ServerMsg): void;
  onState(state: ConnectionState): void;
}

/** A WebSocket that reconnects until told to stop. */
export class LiveSocket {
  private ws?: WebSocket;
  private attempts = 0;
  private retry?: ReturnType<typeof setTimeout>;
  private ping?: ReturnType<typeof setInterval>;
  private pong?: ReturnType<typeof setTimeout>;
  private stopped = false;

  constructor(
    private readonly url: string,
    private readonly handlers: Handlers,
  ) {}

  start() {
    window.addEventListener("online", this.reconnectNow);
    document.addEventListener("visibilitychange", this.onVisible);
    this.connect();
  }

  stop() {
    this.stopped = true;
    window.removeEventListener("online", this.reconnectNow);
    document.removeEventListener("visibilitychange", this.onVisible);
    this.clearTimers();
    this.detach();
  }

  send(message: ClientMsg) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  private connect() {
    clearTimeout(this.retry);
    this.handlers.onState("connecting");
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data) as ServerMsg;
      if (message.type === "pong") {
        clearTimeout(this.pong);
        return;
      }
      if (message.type === "welcome") {
        this.attempts = 0;
        this.startPinging();
        this.handlers.onOpen();
      }
      this.handlers.onMessage(message);
    };
    ws.onclose = (event) => this.lost(event.code);
  }

  private startPinging() {
    this.clearTimers();
    this.ping = setInterval(() => {
      this.send({ type: "ping" });
      // A dead connection can look open for minutes; don't wait for the browser to notice.
      clearTimeout(this.pong);
      this.pong = setTimeout(() => this.lost(0), PONG_WITHIN_MS);
    }, PING_EVERY_MS);
  }

  private lost(code: number) {
    this.clearTimers();
    this.detach();
    if (this.stopped) return;
    if (code === 4401) return this.handlers.onState("logged-out");
    if (code === 4403) return this.handlers.onState("forbidden");
    this.handlers.onState("offline");
    const backoff = Math.min(500 * 2 ** this.attempts++, MAX_BACKOFF_MS);
    // Jitter stops everyone reconnecting at once after a deploy.
    this.retry = setTimeout(() => this.connect(), backoff * (0.5 + Math.random() / 2));
  }

  private detach() {
    if (!this.ws) return;
    this.ws.onmessage = null;
    this.ws.onclose = null;
    this.ws.close();
    this.ws = undefined;
  }

  private clearTimers() {
    clearTimeout(this.retry);
    clearInterval(this.ping);
    clearTimeout(this.pong);
  }

  private reconnectNow = () => {
    if (!this.ws && !this.stopped && this.retry !== undefined) {
      this.attempts = 0;
      this.connect();
    }
  };

  private onVisible = () => {
    if (document.visibilityState === "visible") this.reconnectNow();
  };
}
