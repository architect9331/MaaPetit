/**
 * Show a toast; one with the same `id` takes the place of the one before. The library is loaded with the first toast, so
 * that importing a service stays cheap. What the toast is about goes on when it cannot be shown.
 */
export function notifyToast(kind: 'success' | 'error' | 'warning' | 'info', message: string, id?: string): void {
  void import('sonner').then(({ toast }) => {
    if (id === undefined) toast[kind](message);
    else toast[kind](message, { id });
  }).catch(() => undefined);
}
