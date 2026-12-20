/** Correlate an event with its writer even when another client's event arrives first. */
export type ConfigEvent = { revision: number; change: string | null };
