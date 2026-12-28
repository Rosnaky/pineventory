import type { Checkout } from "../api/client";

const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export const formatDate = (iso: string) => dateFormat.format(new Date(iso));
export const formatTime = (iso: string) => timeFormat.format(new Date(iso));

export const isOverdue = (checkout: Checkout) =>
  !!checkout.expected_return_date && new Date(checkout.expected_return_date) < new Date();
