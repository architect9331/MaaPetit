/** A thing on the shopping list goes by its name, in whatever way somebody has typed it */

export const truncated = (value: string, max: number) => Array.from(value).slice(0, max).join('');

/** The name as it is kept: without the spaces and the wide letters that somebody typed */
export const keptName = (value: string) => truncated(value.normalize('NFKC').trim().replace(/\s+/g, ' '), 64);

/** Two names are one thing when this is the same */
export const normalizeShoppingName = (value: string) => keptName(value).toLocaleLowerCase();
