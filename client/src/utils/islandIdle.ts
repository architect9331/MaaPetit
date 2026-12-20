/** Use a single deadline, without restarting a timer on every pointer move. */
export function scheduleIslandCollapse(
  timeout: number,
  lastActivity: { current: number },
  blocked: () => boolean,
  collapse: () => void,
) {
  let timer: ReturnType<typeof setTimeout>;
  function check() {
    const remaining = timeout - (Date.now() - lastActivity.current);
    if (remaining > 0) {
      timer = setTimeout(check, Math.min(timeout, remaining));
    } else if (blocked()) {
      // Keyboard focus and menus may stay open without dispatching pointer events.
      timer = setTimeout(check, 500);
    } else {
      collapse();
    }
  }
  timer = setTimeout(check, Math.min(timeout, Math.max(0, timeout - (Date.now() - lastActivity.current))));
  return () => clearTimeout(timer);
}
