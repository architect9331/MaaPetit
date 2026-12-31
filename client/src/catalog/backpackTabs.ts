import places from '@resource-data/item_places.json';
import livingTabs from '@/data/handbook/livingTabs.json';

type Place = keyof typeof places;
/** All places that show what an account has are the tabs of its backpack, but for the list of ingredients at the stove */
export type BackpackSectionId = Exclude<Place, 'stove'>;
/** The tabs of the backpack in the order of the game. The agent (`shared/materials.py`) and the host (`materials.rs`) read them from the same table */
export const BACKPACK_SECTIONS: readonly BackpackSectionId[] = (Object.keys(places) as Place[]).filter((place) => place !== 'stove');
/** Those with ingredients: they show something that the stove lists as well */
export const INGREDIENT_SECTIONS: readonly BackpackSectionId[] = BACKPACK_SECTIONS.filter((tab) =>
  (places[tab] as readonly string[]).some((kind) => (places.stove as readonly string[]).includes(kind)));

/** `scripts/sync_living_catalog.py` writes this list: the catalogs themselves are too large for a page that only asks whether something is there */
const HOMES = new Map(Object.entries(livingTabs).flatMap(([tab, ids]) => ids.map((id) => [String(id), tab as BackpackSectionId] as const)));

/**
 * The tab that shows all there are of a piece of furniture or an outfit. Null for what no tab shows, like a hairstyle, and for all
 * other goods: where a material would be the host knows (`resource/data/item_places.json`), and of the rest nobody does
 */
export const homeTab = (id: string): BackpackSectionId | null => HOMES.get(id) ?? null;
