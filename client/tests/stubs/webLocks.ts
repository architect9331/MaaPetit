/** What `navigator.locks` does for the pages of one browser: turns go round in the order they were asked for. */
export function webLocks() {
  let last: Promise<unknown> = Promise.resolve();
  return {
    request(_name: string, { signal }: { signal: AbortSignal }, work: () => unknown): Promise<unknown> {
      const turn = last.then(() => (signal.aborted ? undefined : work()));
      last = turn.catch(() => undefined);
      return Promise.race([turn, new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); })]);
    },
    /** Some page has its turn now, and keeps it until this is called. */
    hold(): () => void {
      let release!: () => void;
      const kept = new Promise<void>((resolve) => { release = resolve; });
      last = last.then(() => kept);
      return release;
    },
  };
}
