/** The most web searches for one plan, over all its sessions. */
export const MAX_SEARCHES = 8;
/** How they are shared out, in the order in which the topics are searched. */
export const SEARCH_SHARE = { competitors: 2, worries: 2, events: 1, ad_costs: 1, product: 2 };
export type Topic = keyof typeof SEARCH_SHARE;
export const TOPICS = Object.keys(SEARCH_SHARE) as Topic[];
