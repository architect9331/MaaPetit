/**
 * Host configuration change sent through Tauri or WebSocket. The change ID
 * identifies the writer even when another client's event arrives first.
 * A null ID carries a revision, but cannot suppress a refresh as a local echo.
 */
export type ConfigEvent = { revision: number; change: string | null };
