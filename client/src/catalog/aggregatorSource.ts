/**
 * Which site the listings for a server of the game come from: the Chinese one has a site of its own (聚合站), and all the others are on
 * Gameta, which keeps them apart. The server decides it, so nobody chooses a site and none is saved. Settings from before that name the
 * site instead (`aggregatorSource`), hence the way back.
 */
import { GAME_SERVERS, type GameServer } from '@/catalog/gameClock';

export type AggregatorSource = 'cn' | `gameta_${Exclude<GameServer, 'cn'>}`;

export function sourceForServer(server: GameServer = 'cn'): AggregatorSource {
  return server === 'cn' ? 'cn' : `gameta_${server}`;
}

export const AGGREGATOR_SOURCES = GAME_SERVERS.map(sourceForServer);

export function serverForSource(source: unknown): GameServer {
  return GAME_SERVERS.find((server) => sourceForServer(server) === source) ?? 'cn';
}

export function isGametaSource(source: AggregatorSource | undefined): boolean {
  return Boolean(source && source !== 'cn');
}
