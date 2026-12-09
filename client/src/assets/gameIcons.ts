import navWheat from './icons/nav-wheat.webp';
import navFlower from './icons/nav-flower.webp';
import navDish from './icons/nav-dish.webp';
import navStarsea from './icons/nav-starsea.webp';
import navPlan from './icons/nav-plan.webp';
import navCards from './icons/nav-cards.webp';
import navGift from './icons/nav-gift.webp';
import navStats from './icons/nav-stats.webp';
import navTicket from './icons/nav-ticket.webp';
import fishIcon from './icons/fish-2.webp';
import homeWorld from './icons/home-world.webp';

/** Bundled offline game sprites matching the Artideck redesign iconography. */
export const GAME_ICONS = {
  wheat: navWheat,
  flower: navFlower,
  dish: navDish,
  starsea: navStarsea,
  plan: navPlan,
  cards: navCards,
  gift: navGift,
  trophy: navStats,
  ticket: navTicket,
  fish: fishIcon,
  homeWorld,
} as const;
