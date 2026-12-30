/** The columns of the cards, by the room there is */
export const listingCardGrid = 'grid grid-cols-[repeat(auto-fill,minmax(min(var(--card-min,288px),100%),1fr))] gap-3 content-start';
// Leave room for a pair of visit controls and the seller menu before adding a column.
export const shopCardGrid = listingCardGrid + ' [--card-min:332px]';
