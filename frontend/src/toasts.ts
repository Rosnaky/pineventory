import { create } from "zustand";

interface Toast {
  id: number;
  message: string;
}
export const useToasts = create<{ toasts: Toast[] }>(() => ({ toasts: [] }));

let nextId = 0;
export function notify(message: string) {
  const { toasts } = useToasts.getState();
  if (toasts.some((toast) => toast.message === message)) return;
  const id = nextId++;
  useToasts.setState({ toasts: [...toasts.slice(-2), { id, message }] });
  setTimeout(
    () => useToasts.setState((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) })),
    5000,
  );
}
