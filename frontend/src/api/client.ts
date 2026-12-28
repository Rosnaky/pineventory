import type { components } from "./schema";

type Schemas = components["schemas"];
export type Item = Schemas["ItemOut"];
export type Checkout = Schemas["CheckoutOut"];
export type AuditEntry = Schemas["AuditOut"];
export type User = Schemas["UserOut"];
export type Guild = Schemas["GuildOut"];
export type Me = Schemas["MeOut"];
export type Snapshot = Schemas["SnapshotOut"];
export type AuditPage = Schemas["AuditPageOut"];
export type Presence = Schemas["Presence"];
export type ItemCreate = Schemas["ItemCreateIn"];
export type Batch = Schemas["BatchIn"];
export type CheckoutRequest = Schemas["CheckoutIn"];
export type ServerMsg = Schemas["ServerMsg"];
export type ClientMsg = Schemas["ClientMsg"];
export type Subteam = Schemas["Subteam"];

/** The item fields people can edit, as they appear on the wire. */
export type ItemChanges = Partial<
  Pick<
    Item,
    | "item_name"
    | "quantity_total"
    | "location"
    | "subteam"
    | "point_of_contact"
    | "purchase_order"
  > & { description: string }
>;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ApiError(0, "Can't reach the server. Check your connection.");
  }
  if (!response.ok) throw new ApiError(response.status, await errorMessage(response));
  return (response.status === 204 ? undefined : await response.json()) as T;
}

async function errorMessage(response: Response): Promise<string> {
  try {
    const { detail } = await response.json();
    if (typeof detail === "string") return detail;
    // Validation errors arrive as a list
    if (Array.isArray(detail) && detail[0]?.msg) return detail[0].msg;
  } catch {
    // Not JSON, for example a proxy error page
  }
  return `Something went wrong (${response.status})`;
}

export const getMe = () => request<Me>("GET", "/api/me");
export const logout = () => request<void>("POST", "/auth/logout");

export function guildApi(guildId: string) {
  const base = `/api/guilds/${guildId}`;
  return {
    snapshot: () => request<Snapshot>("GET", `${base}/snapshot`),
    audit: () => request<AuditPage>("GET", `${base}/audit`),
    members: (query: string) =>
      request<User[]>("GET", `${base}/members?query=${encodeURIComponent(query)}`),
    createItem: (item: ItemCreate) => request<Item>("POST", `${base}/items`, item),
    updateItem: (id: number, changes: ItemChanges) =>
      request<Item>("PATCH", `${base}/items/${id}`, changes),
    batch: (batch: Batch) => request<Item[]>("POST", `${base}/items/batch`, batch),
    deleteItem: (id: number) => request<void>("DELETE", `${base}/items/${id}`),
    checkout: (body: CheckoutRequest) => request<Checkout>("POST", `${base}/checkouts`, body),
    returnCheckout: (id: number) => request<void>("POST", `${base}/checkouts/${id}/return`),
  };
}
export type GuildApi = ReturnType<typeof guildApi>;
