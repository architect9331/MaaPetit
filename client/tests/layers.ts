/**
 * The folders of `client/src` that the pages stand in, from the bottom up (`layers.test.ts`). A test that holds the pages to something looks
 * into all of them, so it asks here: with a list of its own it would say nothing at all about the next one.
 */
export const LAYERS = ['catalog', 'records', 'tasks', 'runs', 'flows', 'components/items', 'components/options', 'features'];

/** `file`: its path under `src` */
export const inLayers = (file: string) => LAYERS.some((layer) => file.startsWith(`${layer}/`));
